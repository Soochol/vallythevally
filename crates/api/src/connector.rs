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

#[cfg(test)]
mod tests {
    use axum::Router;
    use axum::http::header::AUTHORIZATION;
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;

    use super::*;

    #[test]
    fn the_account_server_is_https_or_a_loopback_origin() {
        for good in ["https://account.example.com", "https://account.example.com/", "http://127.0.0.1:8090", "http://[::1]:8090"] {
            assert!(AccountServerUrl::parse(good).is_ok(), "{good}");
        }
        for bad in ["http://account.example.com", "http://localhost:8090", "ftp://127.0.0.1", "https://user@account.example.com", "https://account.example.com/v1", "https://account.example.com/?a=1", "not a url", ""] {
            assert!(AccountServerUrl::parse(bad).is_err(), "{bad}");
        }
        assert_eq!(AccountServerUrl::parse("https://account.example.com/").unwrap().as_str(), "https://account.example.com");
    }

    async fn me_handler(headers: HeaderMap) -> Response {
        let token = headers.get(AUTHORIZATION).and_then(|value| value.to_str().ok()).and_then(|value| value.strip_prefix("Bearer "));
        match token {
            Some("ok-google") => (StatusCode::OK, axum::Json(serde_json::json!({"provider": "google", "subject": "sub-1"}))).into_response(),
            Some("ok-naver") => (StatusCode::OK, axum::Json(serde_json::json!({"provider": "naver", "subject": "sub-2"}))).into_response(),
            Some("empty-subject") => (StatusCode::OK, axum::Json(serde_json::json!({"provider": "google", "subject": ""}))).into_response(),
            Some("missing-subject") => (StatusCode::OK, axum::Json(serde_json::json!({"provider": "google"}))).into_response(),
            Some("unauthorized") => StatusCode::UNAUTHORIZED.into_response(),
            Some("forbidden") => StatusCode::FORBIDDEN.into_response(),
            Some("server-error") => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            Some("bad-json") => (StatusCode::OK, "not-json").into_response(),
            _ => StatusCode::BAD_REQUEST.into_response(),
        }
    }

    #[tokio::test]
    async fn account_server_verifier_maps_every_me_response_branch() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let app = Router::new().route("/v1/me", get(me_handler));
            let _ = axum::serve(listener, app).await;
        });
        let url = AccountServerUrl::parse(&format!("http://{addr}")).unwrap();
        let verifier = AccountServerVerifier::new(&url).unwrap();

        assert_eq!(verifier.verify("ok-google").await, Ok(ConnectorIdentity { provider: LoginProvider::Google, subject: "sub-1".to_owned() }));
        assert_eq!(verifier.verify("ok-naver").await, Ok(ConnectorIdentity { provider: LoginProvider::Naver, subject: "sub-2".to_owned() }));
        assert_eq!(verifier.verify("empty-subject").await, Err(ConnectorFailure::Rejected));
        assert_eq!(verifier.verify("missing-subject").await, Err(ConnectorFailure::Rejected));
        assert_eq!(verifier.verify("unauthorized").await, Err(ConnectorFailure::Rejected));
        assert_eq!(verifier.verify("forbidden").await, Err(ConnectorFailure::Rejected));
        assert_eq!(verifier.verify("server-error").await, Err(ConnectorFailure::Unavailable));
        assert_eq!(verifier.verify("bad-json").await, Err(ConnectorFailure::Unavailable));

        server.abort();
        let _ = server.await;
        assert_eq!(verifier.verify("ok-google").await, Err(ConnectorFailure::Unavailable));
    }
}
