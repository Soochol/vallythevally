use std::future::Future;
use std::net::IpAddr;
use std::pin::Pin;
use std::time::Duration;

use contract::session::LoginProvider;
use serde::Deserialize;

use crate::secrets::Secret;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountServerUrl(reqwest::Url);

impl AccountServerUrl {
    pub fn parse(value: &str) -> Result<Self, String> {
        let url = reqwest::Url::parse(value).map_err(|_| "주소를 읽을 수 없습니다".to_owned())?;
        let loopback_ip = url.host_str().is_some_and(|host| host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()));
        let scheme_ok = url.scheme() == "https" || (url.scheme() == "http" && loopback_ip);
        if !scheme_ok || url.host_str().is_none() {
            return Err("https 주소이거나 루프백 IP의 http 주소여야 합니다".into());
        }
        if url.path() != "/" || url.query().is_some() || url.fragment().is_some() || !url.username().is_empty() || url.password().is_some() {
            return Err("경로·질의·계정 정보 없이 출처만 적습니다".into());
        }
        Ok(AccountServerUrl(url))
    }

    pub fn as_str(&self) -> &str {
        self.0.as_str().trim_end_matches('/')
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectorFailure {
    Rejected,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectorIdentity {
    pub provider: LoginProvider,
    pub subject: String,
}

#[derive(Deserialize)]
struct MeResponse {
    provider: LoginProvider,
    #[serde(default)]
    subject: Option<String>,
}

pub type ConnectorFuture<'a> = Pin<Box<dyn Future<Output = Result<ConnectorIdentity, ConnectorFailure>> + Send + 'a>>;

pub trait ConnectorVerifier: Send + Sync {
    fn verify<'a>(&'a self, token: &'a str) -> ConnectorFuture<'a>;
}

pub struct AccountServerVerifier {
    http: reqwest::Client,
    origin: String,
}

impl AccountServerVerifier {
    pub fn new(url: &AccountServerUrl) -> Result<AccountServerVerifier, reqwest::Error> {
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(AccountServerVerifier { http, origin: url.as_str().to_owned() })
    }
}

impl ConnectorVerifier for AccountServerVerifier {
    fn verify<'a>(&'a self, token: &'a str) -> ConnectorFuture<'a> {
        let secret = Secret::new(token);
        Box::pin(async move {
            let response = self
                .http
                .get(format!("{}/v1/me", self.origin))
                .bearer_auth(secret.expose())
                .send()
                .await
                .map_err(|_| ConnectorFailure::Unavailable)?;
            let status = response.status();
            if !status.is_success() {
                return Err(if matches!(status.as_u16(), 401 | 403) { ConnectorFailure::Rejected } else { ConnectorFailure::Unavailable });
            }
            let me: MeResponse = response.json().await.map_err(|_| ConnectorFailure::Unavailable)?;
            let subject = me.subject.filter(|subject| !subject.is_empty()).ok_or(ConnectorFailure::Rejected)?;
            Ok(ConnectorIdentity { provider: me.provider, subject })
        })
    }
}
