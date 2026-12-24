mod google;
mod naver;

use crate::config::{ApiConfig, GoogleConfig, NaverConfig, PublicUrl};
use crate::store::ProfileUpdate;
use contract::session::LoginProvider as Provider;
use std::time::Duration;
use url::Url;

#[derive(Debug)]
pub struct IdpFailure(pub &'static str);

pub struct IdpClient {
    http: reqwest::Client,
    public_url: PublicUrl,
    google: Option<GoogleConfig>,
    naver: Option<NaverConfig>,
}

pub struct IdpIdentity {
    pub subject: String,
    pub profile: ProfileUpdate,
}

pub struct AuthorizeParams<'a> {
    pub state: &'a str,
    pub nonce: &'a str,
    pub code_challenge: Option<&'a str>,
}

pub struct CodeGrant<'a> {
    pub code: &'a str,
    pub state: &'a str,
    pub nonce: &'a str,
    pub code_verifier: Option<&'a str>,
    pub now_secs: i64,
}

impl IdpClient {
    pub fn new(config: &ApiConfig) -> Self {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .expect("HTTP 클라이언트를 만들지 못했다");
        Self {
            http,
            public_url: config.public_url.clone(),
            google: config.google.clone(),
            naver: config.naver.clone(),
        }
    }

    pub fn is_enabled(&self, provider: Provider) -> bool {
        match provider {
            Provider::Google => self.google.is_some(),
            Provider::Naver => self.naver.is_some(),
            Provider::Email => false,
        }
    }

    pub fn authorize_url(&self, provider: Provider, params: AuthorizeParams<'_>) -> Option<Url> {
        let redirect_uri = self.public_url.callback_url(provider.as_str());
        match provider {
            Provider::Google => self.google.as_ref().map(|config| google::authorize_url(config, &redirect_uri, params)),
            Provider::Naver => self.naver.as_ref().map(|config| naver::authorize_url(config, &redirect_uri, params)),
            Provider::Email => None,
        }
    }

    pub async fn identity(&self, provider: Provider, grant: CodeGrant<'_>) -> Result<IdpIdentity, IdpFailure> {
        let redirect_uri = self.public_url.callback_url(provider.as_str());
        let identity = match provider {
            Provider::Google => {
                let config = self.google.as_ref().ok_or(IdpFailure("비활성화된 로그인 방식이다"))?;
                google::identity(&self.http, config, &redirect_uri, grant).await?
            }
            Provider::Naver => {
                let config = self.naver.as_ref().ok_or(IdpFailure("비활성화된 로그인 방식이다"))?;
                naver::identity(&self.http, config, &redirect_uri, grant).await?
            }
            Provider::Email => return Err(IdpFailure("외부 로그인 방식이 아니다")),
        };
        if identity.subject.is_empty() || identity.subject.len() > 255 {
            return Err(IdpFailure("subject 형식이 맞지 않는다"));
        }
        Ok(identity)
    }
}

fn transport_failure(error: reqwest::Error) -> IdpFailure {
    tracing::warn!(timeout = error.is_timeout(), connect = error.is_connect(), "IdP 요청 실패");
    IdpFailure("IdP에 닿지 못했다")
}
