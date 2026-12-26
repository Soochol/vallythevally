use std::sync::Arc;
use std::time::Duration;

use domain::KstTime;
use market_time::Clock;
use server::config::Secret;
use broker_io::instance::{InstanceLock, LockError};
use broker_io::kiwoom::auth::{KiwoomAuth, TokenGen};
use broker_io::kiwoom::error::CodeKey;
use broker_io::kiwoom::rest::{GateCause, KiwoomError, KiwoomRest};
use broker_io::kiwoom::token_file::TokenFile;
use broker_io::kiwoom::transport::Transport;
use tokio::sync::Mutex;
use tokio::time::{Instant, sleep_until};

use crate::keys::ActiveKey;
use crate::upstream::is_upstream_down;

const UNKNOWN_RETRY: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Halted {
    pub text: String,
    pub is_8050: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Issue {
    Issued(u64),
    Halted(Halted),
    Retry(Duration),
    UpstreamDown(Duration),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Renewal {
    pub revoke_failure: Option<String>,
    pub issue: Issue,
}

pub struct KeyTokens {
    rest: KiwoomRest,
    clock: Clock,
    _lock: InstanceLock,
}

impl KeyTokens {
    pub fn open(key: &ActiveKey, transport: Arc<dyn Transport>, clock: Clock) -> Result<KeyTokens, LockError> {
        let lock = InstanceLock::acquire(&key.lock_path)?;
        let file = TokenFile::new(key.token_path.clone(), &lock);
        let auth = KiwoomAuth::new(key.app_key.clone(), key.app_secret.clone(), Some(file));
        Ok(KeyTokens { rest: KiwoomRest::new(transport, auth, clock.clone()), clock, _lock: lock })
    }

    pub fn rest(&self) -> &KiwoomRest {
        &self.rest
    }

    pub fn current(&self) -> Option<(Secret<String>, u64)> {
        self.rest.auth().current(self.clock.now()).map(|(token, TokenGen(generation))| (token, generation))
    }

    pub fn expires_at(&self) -> Option<i64> {
        self.rest.auth().token_expires_at().map(|at| at.unix())
    }

    pub fn issued_since(&self, cutoff: KstTime) -> bool {
        self.rest.auth().issued_at().is_some_and(|at| at >= cutoff)
    }

    pub fn needs_issue(&self) -> bool {
        self.rest.auth().needs_issue(self.clock.now())
    }

    pub fn halted(&self) -> Option<Halted> {
        self.rest.auth().halted().map(|halt| Halted { is_8050: halt.is_8050(), text: KiwoomError::from(halt).to_string() })
    }

    pub fn wait_before_issue(&self) -> Duration {
        let now = self.clock.now();
        self.rest.auth().issue_blocked_until(now).map_or(Duration::ZERO, |until| seconds_until(until.unix() - now.unix()))
    }

    pub fn invalidate(&self, generation: u64) {
        let _ = self.rest.auth().invalidate(TokenGen(generation));
    }

    pub async fn renew(&self) -> Renewal {
        let revoke_failure = self.rest.revoke_token().await.err().map(|error| error.to_string());
        Renewal { revoke_failure, issue: self.issue().await }
    }

    pub async fn issue(&self) -> Issue {
        match self.rest.issue_token().await {
            Ok(TokenGen(generation)) => Issue::Issued(generation),
            Err(error) => self.judge(error),
        }
    }

    fn judge(&self, error: KiwoomError) -> Issue {
        if let Some(halted) = self.halted() {
            return Issue::Halted(halted);
        }
        if error.manual_action_required() {
            let is_8050 = error.failure().is_some_and(|failure| failure.detail() == Some(CodeKey::Rest(8050)));
            return Issue::Halted(Halted { text: error.to_string(), is_8050 });
        }
        let wait = self.next_issue_wait(&error);
        if is_upstream_down(&error) {
            return Issue::UpstreamDown(wait);
        }
        Issue::Retry(wait)
    }

    fn next_issue_wait(&self, error: &KiwoomError) -> Duration {
        let now = self.clock.now();
        let wait = match error {
            KiwoomError::Gated { until, cause: GateCause::IssueInterval } => Some(seconds_until(until.unix() - now.unix())),
            _ => Some(self.wait_before_issue()).filter(|wait| !wait.is_zero()),
        };
        wait.unwrap_or(UNKNOWN_RETRY)
    }
}

fn seconds_until(seconds: i64) -> Duration {
    Duration::from_secs(seconds.max(0) as u64 + 1)
}

pub struct IssueLane {
    spacing: Duration,
    last_started: Mutex<Option<Instant>>,
}

impl IssueLane {
    pub fn new(spacing: Duration) -> IssueLane {
        IssueLane { spacing, last_started: Mutex::new(None) }
    }

    pub async fn issue(&self, tokens: &KeyTokens) -> Issue {
        let mut last_started = self.last_started.lock().await;
        if let Some(previous) = *last_started {
            sleep_until(previous + self.spacing).await;
        }
        *last_started = Some(Instant::now());
        tokens.issue().await
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use domain::KstDate;
    use futures::future::BoxFuture;
    use market_time::kst;
    use broker_io::kiwoom::token_file::credential_id;
    use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, TransportError};
    use shared_data::Broker;

    use super::*;
    use crate::keys::{KeyIdentity, KeyRole};
    use crate::protocol::KeyName;

    const MAINTENANCE_PAGE: &str = "<html><body>서비스 점검 중</body></html>";
    const ISSUE_INTERVAL_SECONDS: u64 = 600;

    struct Scripted {
        replies: Mutex<VecDeque<Result<HttpResponse, TransportError>>>,
        sent: Mutex<usize>,
    }

    impl Scripted {
        fn new(replies: Vec<Result<HttpResponse, TransportError>>) -> Arc<Scripted> {
            Arc::new(Scripted { replies: Mutex::new(replies.into()), sent: Mutex::new(0) })
        }

        fn sent(&self) -> usize {
            *self.sent.lock().unwrap()
        }
    }

    impl Transport for Scripted {
        fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            assert_eq!(request.api_id.as_str(), "au10001");
            *self.sent.lock().unwrap() += 1;
            let reply = self.replies.lock().unwrap().pop_front().expect("시험이 정한 응답보다 많이 불렀다");
            Box::pin(async move { reply })
        }
    }

    fn reply(status: u16, body: &str) -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status, next_key: None, body: body.to_owned() })
    }

    fn token_reply() -> Result<HttpResponse, TransportError> {
        reply(200, r#"{"token":"FAKE-TOKEN-1","expires_dt":"20991231000000","return_code":0,"return_msg":"정상"}"#)
    }

    fn key(folder: &std::path::Path) -> ActiveKey {
        let name = "collect-01";
        let app_key = "FAKE-APPKEY-collect-01".to_owned();
        ActiveKey {
            broker: Broker::Kiwoom,
            identity: KeyIdentity { name: KeyName::parse(name).unwrap(), role: KeyRole::Collecting, app_key_hash: credential_id(&app_key) },
            app_key: Secret::new(app_key),
            app_secret: Secret::new("FAKE-SECRET-collect-01".to_owned()),
            token_path: folder.join(name).join("token.json"),
            lock_path: folder.join(name).join("collector.lock"),
        }
    }

    fn open(replies: Vec<Result<HttpResponse, TransportError>>) -> (KeyTokens, Arc<Scripted>, Clock, tempfile::TempDir) {
        let folder = tempfile::tempdir().unwrap();
        let clock = Clock::fake(kst(KstDate::new(2026, 12, 5).unwrap(), 7, 30, 0));
        let transport = Scripted::new(replies);
        let tokens = KeyTokens::open(&key(folder.path()), transport.clone(), clock.clone()).unwrap();
        (tokens, transport, clock, folder)
    }

    #[tokio::test]
    async fn a_maintenance_answer_to_the_issue_is_retried_at_the_next_issue_interval_and_never_halts() {
        let answers = [reply(200, MAINTENANCE_PAGE), reply(503, "<html></html>"), reply(200, ""), reply(502, "Bad Gateway"), reply(200, "점검 중입니다"), reply(504, "")];
        let (tokens, transport, clock, _folder) = open(answers.into_iter().chain([token_reply()]).collect());
        for round in 0..6 {
            let Issue::UpstreamDown(wait) = tokens.issue().await else { panic!("{round}번째 발급이 상류 장애로 판정되지 않았다") };
            assert!(wait.as_secs() > ISSUE_INTERVAL_SECONDS - 5 && wait.as_secs() <= ISSUE_INTERVAL_SECONDS + 5, "{round}: {wait:?}");
            assert_eq!(tokens.halted(), None, "{round}");
            assert!(tokens.needs_issue(), "{round}");
            clock.jump(wait.as_secs() as i64);
        }
        assert_eq!(tokens.issue().await, Issue::Issued(1));
        assert_eq!(transport.sent(), 7);
        assert!(!tokens.needs_issue());
    }

    #[tokio::test]
    async fn an_issue_asked_inside_the_interval_waits_without_sending() {
        let (tokens, transport, clock, _folder) = open(vec![reply(200, MAINTENANCE_PAGE), token_reply()]);
        let Issue::UpstreamDown(wait) = tokens.issue().await else { panic!("상류 장애로 판정되지 않았다") };
        clock.jump(60);
        assert!(matches!(tokens.issue().await, Issue::Retry(_)));
        assert_eq!(transport.sent(), 1);
        clock.jump(wait.as_secs() as i64);
        assert_eq!(tokens.issue().await, Issue::Issued(1));
    }

    #[tokio::test]
    async fn a_rejected_terminal_still_halts_with_the_8050_flag() {
        let blocked = r#"{"return_code":3,"return_msg":"인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다]"}"#;
        let (tokens, transport, _clock, _folder) = open(vec![reply(200, blocked)]);
        let Issue::Halted(halted) = tokens.issue().await else { panic!("멈춤이어야 한다") };
        assert!(halted.is_8050);
        assert!(tokens.halted().is_some());
        assert_eq!(transport.sent(), 1);
    }

    #[tokio::test]
    async fn a_refused_connection_is_a_plain_retry_not_an_upstream_down() {
        let (tokens, _transport, _clock, _folder) = open(vec![Err(TransportError::refused())]);
        assert!(matches!(tokens.issue().await, Issue::Retry(_)));
        assert_eq!(tokens.halted(), None);
    }
}
