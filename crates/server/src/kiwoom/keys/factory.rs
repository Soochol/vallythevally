use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tokio::task::JoinHandle;

use crate::api::KiwoomEnvironment;
use crate::clock::Clock;
use crate::config::{KisCredentials, KiwoomCredentials, Secret};
use crate::kis::auth::KisAuth;
use crate::kis::link::{KisLane, KisLink};
use crate::kis::rest::KisRest;
use crate::kis::transport::Transport as KisTransport;
use crate::kiwoom::auth::KiwoomAuth;
use crate::kiwoom::key_file::{FileBases, KeyFile, KeyPaths, StartupKey, paths_for_key};
use crate::kiwoom::link::Link;
use crate::kiwoom::rest::KiwoomRest;
use crate::kiwoom::stream::{AccountFeed, KiwoomStream};
use crate::kiwoom::token_file::TokenFile;
use crate::kiwoom::transport::Transport;

struct LaneTasks {
    _stream: KiwoomStream,
    tasks: Vec<JoinHandle<()>>,
}

impl Drop for LaneTasks {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

#[derive(Clone)]
pub struct Lane {
    pub rest: KiwoomRest,
    pub link: Link,
    pub account: AccountFeed,
    _owned: Option<Arc<LaneTasks>>,
}

impl Lane {
    pub fn market(rest: KiwoomRest, link: Link, account: AccountFeed) -> Lane {
        Lane { rest, link, account, _owned: None }
    }
}

pub struct LaneFactory {
    pub transport: Arc<dyn Transport>,
    pub clock: Clock,
    pub environment: KiwoomEnvironment,
    pub spacing: Option<Duration>,
    pub ws_url: Option<String>,
    pub bases: FileBases,
}

impl LaneFactory {
    pub fn token_file(&self, paths: &KeyPaths) -> TokenFile {
        TokenFile::held(paths.token.clone(), self.bases.held).with_environment(self.environment)
    }

    pub(super) fn paths_for(&self, credentials: &KiwoomCredentials, base_taken: bool, listed: &[KiwoomCredentials]) -> KeyPaths {
        paths_for_key(&self.bases, self.environment, credentials, base_taken, listed)
    }

    pub(super) fn account_lane(&self, paths: &KeyPaths, credentials: &KiwoomCredentials) -> Lane {
        let auth = KiwoomAuth::new(credentials.app_key.clone(), credentials.app_secret.clone(), Some(self.token_file(paths)));
        let rest = match self.spacing {
            None => KiwoomRest::for_environment(self.transport.clone(), auth, self.clock.clone(), self.environment),
            Some(spacing) => KiwoomRest::build(self.transport.clone(), auth, self.clock.clone(), spacing, self.environment),
        };
        rest.set_access(crate::kiwoom::rest::Access::Closed);
        let link = Link::account_only(rest.clone(), self.clock.clone());
        let mut tasks = Vec::new();
        let stream = match &self.ws_url {
            Some(url) => {
                let (stream, mut events) = KiwoomStream::spawn(url.clone(), rest.clone(), self.clock.clone());
                tasks.push(tokio::spawn(async move { while events.recv().await.is_some() {} }));
                stream
            }
            None => KiwoomStream::detached().0,
        };
        Lane { rest, link, account: stream.account_feed(), _owned: Some(Arc::new(LaneTasks { _stream: stream, tasks })) }
    }
}

#[derive(Clone)]
pub struct KisFactory {
    pub transport: Arc<dyn KisTransport>,
    pub clock: Clock,
    pub token_base: PathBuf,
    pub feed: Option<crate::kis::feed::KisFeedParts>,
}

impl KisFactory {
    pub(super) fn lane(&self, token_path: PathBuf, credentials: &KiwoomCredentials) -> KisLane {
        let kis_credentials = KisCredentials { app_key: credentials.app_key.clone(), app_secret: credentials.app_secret.clone() };
        let auth = KisAuth::new(kis_credentials, token_path, self.transport.clone(), self.clock.clone());
        KisLink::lane_with_notices(KisRest::new(self.transport.clone(), auth), self.clock.clone(), self.feed.as_ref().map(|feed| feed.connect.clone()))
    }
}

pub struct KeySetup {
    pub store: KeyFile,
    pub keys: Vec<StartupKey>,
    pub factory: LaneFactory,
}

pub(super) fn identity_parts(factory: &LaneFactory, credentials: &KiwoomCredentials, paths: &KeyPaths) -> Option<(Secret<String>, Secret<String>, Option<TokenFile>)> {
    Some((credentials.app_key.clone(), credentials.app_secret.clone(), Some(factory.token_file(paths))))
}
