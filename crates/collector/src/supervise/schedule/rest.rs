use std::path::PathBuf;
use std::time::Duration;

use broker_io::kiwoom::rest::KiwoomRest;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::sleep;

use super::key_desk::KeySeat;
use super::{Daemon, Halt, StageResult, stoppable};
use crate::keys::{ActiveKey, KeyRole};
use crate::shared::{UsageLog, UsagePoller};
use crate::supervise::tokens::{Issue, KeyTokens};

const TOKEN_ATTEMPTS: u32 = 3;
const USAGE_POLL: Duration = Duration::from_secs(5);
const RETRY_SLEEP_CAP: Duration = Duration::from_secs(120);

pub(super) enum Attempt {
    Issued,
    Waited,
    UpstreamDown,
}

pub(super) struct RestSession {
    tokens: KeyTokens,
    usage: JoinHandle<()>,
    _seat: KeySeat,
}

impl Drop for RestSession {
    fn drop(&mut self) {
        self.usage.abort();
    }
}

fn record_usage(tokens: &KeyTokens, key: &ActiveKey, data_dir: PathBuf) -> JoinHandle<()> {
    let (rest, name, broker) = (tokens.rest().clone(), key.identity.name.clone(), key.broker);
    tokio::spawn(async move {
        let (log, mut poller) = (UsageLog::new(data_dir), UsagePoller::default());
        let mut tick = tokio::time::interval(USAGE_POLL);
        loop {
            tick.tick().await;
            if let Some(minute) = poller.take(&rest.usage())
                && let Err(error) = log.append(&name, broker, &minute)
            {
                tracing::error!(key = %name, %error, "사용량 줄을 쓰지 못했습니다");
            }
        }
    })
}

impl RestSession {
    pub(super) fn rest(&self) -> &KiwoomRest {
        self.tokens.rest()
    }
}

impl Daemon {
    pub(super) fn rest_key(&self) -> (&ActiveKey, bool) {
        match self.keys.iter().find(|key| key.identity.role == KeyRole::Spare) {
            Some(spare) => (spare, true),
            None => (&self.keys[0], false),
        }
    }

    pub(super) async fn open_rest(&self, shutdown: &mut watch::Receiver<bool>) -> StageResult<RestSession> {
        let (key, _) = self.rest_key();
        let seat = stoppable(shutdown, self.desk.reserve(&key.identity.name)).await?;
        let tokens = KeyTokens::open(key, self.transport.clone(), self.clock.clone()).map_err(|error| Halt::Failed(format!("키 {}의 잠금을 잡지 못했습니다: {error}", key.identity.name)))?;
        self.ensure_token(&tokens, shutdown).await?;
        let usage = record_usage(&tokens, key, self.data_dir.clone());
        Ok(RestSession { tokens, usage, _seat: seat })
    }

    pub(super) async fn ensure_token(&self, tokens: &KeyTokens, shutdown: &mut watch::Receiver<bool>) -> StageResult<()> {
        let mut last = Attempt::Waited;
        for _ in 0..TOKEN_ATTEMPTS {
            if !tokens.needs_issue() {
                return Ok(());
            }
            last = self.issue_with_retry(tokens, shutdown).await?;
            if matches!(last, Attempt::Issued) {
                return Ok(());
            }
        }
        Err(match last {
            Attempt::UpstreamDown => Halt::UpstreamDown("토큰을 받지 못했습니다: 발급 원천이 응답하지 않습니다".to_owned()),
            Attempt::Issued | Attempt::Waited => Halt::Failed("토큰을 받지 못했습니다".to_owned()),
        })
    }

    pub(super) async fn issue_with_retry(&self, tokens: &KeyTokens, shutdown: &mut watch::Receiver<bool>) -> StageResult<Attempt> {
        let wait = tokens.wait_before_issue();
        if !wait.is_zero() {
            stoppable(shutdown, sleep(wait)).await?;
        }
        match stoppable(shutdown, self.lane.issue(tokens)).await? {
            Issue::Issued(_) => Ok(Attempt::Issued),
            Issue::Halted(halted) => Err(Halt::Failed(format!("토큰을 받을 수 없습니다: {}", halted.text))),
            Issue::Retry(wait) => {
                stoppable(shutdown, sleep(wait.min(RETRY_SLEEP_CAP))).await?;
                Ok(Attempt::Waited)
            }
            Issue::UpstreamDown(wait) => {
                stoppable(shutdown, sleep(wait.min(RETRY_SLEEP_CAP))).await?;
                Ok(Attempt::UpstreamDown)
            }
        }
    }
}
