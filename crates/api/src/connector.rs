use std::future::Future;
use std::pin::Pin;

use contract::session::LoginProvider;
use server::account::client::{AccountClient, ClientError};
use server::account::AccountServerUrl;
use server::api::AccountProvider;
use server::config::Secret;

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

pub type ConnectorFuture<'a> = Pin<Box<dyn Future<Output = Result<ConnectorIdentity, ConnectorFailure>> + Send + 'a>>;

pub trait ConnectorVerifier: Send + Sync {
    fn verify<'a>(&'a self, token: &'a str) -> ConnectorFuture<'a>;
}

pub struct AccountServerVerifier {
    client: AccountClient,
}

impl AccountServerVerifier {
    pub fn new(url: &AccountServerUrl) -> Result<AccountServerVerifier, reqwest::Error> {
        Ok(AccountServerVerifier { client: AccountClient::new(url)? })
    }
}

impl ConnectorVerifier for AccountServerVerifier {
    fn verify<'a>(&'a self, token: &'a str) -> ConnectorFuture<'a> {
        Box::pin(async move {
            let me = self.client.me(&Secret::new(token.to_owned())).await.map_err(|error| match error {
                ClientError::Rejected(401 | 403) => ConnectorFailure::Rejected,
                ClientError::Rejected(_) | ClientError::Unreachable | ClientError::Malformed => ConnectorFailure::Unavailable,
            })?;
            let provider = match me.provider {
                AccountProvider::Google => LoginProvider::Google,
                AccountProvider::Naver => LoginProvider::Naver,
            };
            let subject = me.subject.ok_or(ConnectorFailure::Rejected)?;
            Ok(ConnectorIdentity { provider, subject })
        })
    }
}
