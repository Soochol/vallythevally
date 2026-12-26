use std::sync::{Arc, MutexGuard};

use domain::KstTime;
use tokio::time::Instant;

use super::*;
use super::queue::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KiwoomError {
    Failed(Failure),
    Gated { until: KstTime, cause: GateCause },
    Stopped(Failure),
    TokenFile(FileError),
    NotConnected,
    Interrupted { retry_at: Option<KstTime> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Closed,
    Interrupted { retry_at: Option<KstTime> },
    Connecting,
    Reconnecting,
    Open,
}

impl Access {
    pub fn is_closed(self) -> bool {
        matches!(self, Access::Closed | Access::Interrupted { .. })
    }

    pub fn is_connecting(self) -> bool {
        matches!(self, Access::Connecting | Access::Reconnecting)
    }

    pub(super) fn refusal(self, halted: impl FnOnce() -> Option<KiwoomError>) -> Option<KiwoomError> {
        match self {
            Access::Closed => Some(KiwoomError::NotConnected),
            Access::Interrupted { retry_at } => Some(halted().unwrap_or(KiwoomError::Interrupted { retry_at })),
            Access::Connecting | Access::Reconnecting | Access::Open => None,
        }
    }

    pub(super) fn reader_refusal(self, halted: impl FnOnce() -> Option<KiwoomError>) -> Option<KiwoomError> {
        match self {
            Access::Reconnecting => Some(halted().unwrap_or(KiwoomError::Interrupted { retry_at: None })),
            other => other.refusal(halted),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateCause {
    IssueInterval,
    Failure(Failure),
    EndpointDown(Failure),
}

impl KiwoomError {
    pub fn failure(&self) -> Option<&Failure> {
        match self {
            KiwoomError::Failed(f) | KiwoomError::Stopped(f) | KiwoomError::Gated { cause: GateCause::Failure(f) | GateCause::EndpointDown(f), .. } => Some(f),
            KiwoomError::Gated { cause: GateCause::IssueInterval, .. } | KiwoomError::TokenFile(_) | KiwoomError::NotConnected | KiwoomError::Interrupted { .. } => None,
        }
    }

    pub fn retry_at(&self) -> Option<KstTime> {
        match self {
            KiwoomError::Gated { until, .. } => Some(*until),
            KiwoomError::Interrupted { retry_at } => *retry_at,
            KiwoomError::Failed(_) | KiwoomError::Stopped(_) | KiwoomError::TokenFile(_) | KiwoomError::NotConnected => None,
        }
    }

    pub fn manual_action_required(&self) -> bool {
        matches!(self, KiwoomError::Stopped(_) | KiwoomError::TokenFile(_))
    }

    pub fn link_closure(&self) -> LinkClosure {
        if matches!(self, KiwoomError::Interrupted { .. }) { LinkClosure::Interrupted } else { LinkClosure::NotClosed }
    }

    pub fn kiwoom_unusable(&self) -> bool {
        self.shown_reason().kiwoom_unusable(self.link_closure())
    }

    pub fn upstream_down(&self) -> bool {
        matches!(self, KiwoomError::Failed(f) | KiwoomError::Gated { cause: GateCause::Failure(f) | GateCause::EndpointDown(f), .. } if f.category() == Category::UpstreamDown)
    }

    pub fn upstream_not_answering(&self) -> bool {
        match self {
            KiwoomError::Failed(f) | KiwoomError::Gated { cause: GateCause::Failure(f) | GateCause::EndpointDown(f), .. } => matches!(f.category(), Category::UpstreamDown | Category::Transient),
            KiwoomError::Interrupted { .. } => true,
            KiwoomError::Gated { cause: GateCause::IssueInterval, .. } | KiwoomError::Stopped(_) | KiwoomError::TokenFile(_) | KiwoomError::NotConnected => false,
        }
    }

    pub fn user_message(&self) -> String {
        self.user_message_retrying_at(self.retry_at())
    }

    pub fn user_message_retrying_at(&self, retry_at: Option<KstTime>) -> String {
        let failure = self.failure();
        if failure.is_some_and(|f| f.category() == Category::AuthBlocked && f.detail() == Some(error::CodeKey::Rest(8050))) {
            return AUTH_8050_TEXT.to_owned();
        }
        let shown = self.shown();
        let vendor = failure.and_then(Failure::vendor_reason).and_then(error::VendorReason::known_text);
        shown.reason.upstream_message(vendor, retry_at).unwrap_or_else(|| self.to_string())
    }

    pub fn shown(&self) -> Shown {
        Shown { code: self.shown_code(), reason: self.shown_reason(), retry_at: self.retry_at(), manual_action_required: self.manual_action_required() }
    }

    pub(super) fn shown_code(&self) -> ApiErrorCode {
        match self.failure().map(Failure::surface) {
            Some(Surface::Unavailable) => ApiErrorCode::KiwoomUnavailable,
            Some(Surface::AuthFailed) => ApiErrorCode::KiwoomAuthFailed,
            Some(Surface::UnknownSymbol) => ApiErrorCode::UnknownSymbol,
            Some(Surface::Internal) => ApiErrorCode::Internal,
            None if matches!(self, KiwoomError::TokenFile(_)) => ApiErrorCode::KiwoomAuthFailed,
            None => ApiErrorCode::KiwoomUnavailable,
        }
    }

    pub(super) fn shown_reason(&self) -> ApiErrorReason {
        use ApiErrorReason as R;
        let Some(f) = self.failure() else {
            return match self {
                KiwoomError::TokenFile(_) => R::TokenFile,
                KiwoomError::NotConnected => R::NotConnected,
                KiwoomError::Interrupted { .. } => R::UpstreamMaintenance,
                _ => R::IssueInterval,
            };
        };
        match f.category() {
            Category::RateLimit => R::RateLimited,
            Category::Transient => match f.note() {
                Note::Transport(t) if t.timed_out => R::KiwoomTimeout,
                Note::Transport(_) | Note::QueueGone => R::KiwoomUnreachable,
                _ => R::KiwoomError,
            },
            Category::TokenInvalid => R::TokenInvalid,
            Category::AuthBlocked => R::AuthBlocked,
            Category::AuthIndeterminate => R::AuthIndeterminate,
            Category::InvalidRequest | Category::BatchLimit => R::InvalidRequest,
            Category::BusinessRejected => R::BusinessRejected,
            Category::SymbolMismatch => R::SymbolMismatch,
            Category::Unsupported => R::Unsupported,
            Category::Protocol => R::Protocol,
            Category::UpstreamDown => R::UpstreamMaintenance,
            Category::Unknown | Category::RealtimeCapacity | Category::ControlRejected | Category::SubscriptionMismatch => R::UnknownFailure,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shown {
    pub code: ApiErrorCode,
    pub reason: ApiErrorReason,
    pub retry_at: Option<KstTime>,
    pub manual_action_required: bool,
}

impl fmt::Display for KiwoomError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KiwoomError::Failed(failure) => failure.fmt(f),
            KiwoomError::Gated { until, cause: GateCause::IssueInterval } => write!(
                f,
                "키움 토큰은 발급 사이를 {}분 띄웁니다. {until}부터 다시 받으니 그 뒤에 다시 시도하세요",
                MIN_ISSUE_INTERVAL_SECS / 60
            ),
            KiwoomError::Gated { until, cause: GateCause::Failure(failure) | GateCause::EndpointDown(failure) } => write!(f, "{failure}. {until}에 확인 요청 하나를 보냅니다"),
            KiwoomError::Stopped(failure) => match failure.category() {
                Category::AuthBlocked | Category::Unsupported => failure.fmt(f),
                _ => write!(f, "{failure}. 운영자가 확인하고 서버를 다시 켤 때까지 보내지 않습니다"),
            },
            KiwoomError::NotConnected => f.write_str("키움에 연결하지 않았습니다. 시스템 설정에서 연결하세요"),
            KiwoomError::Interrupted { retry_at: Some(at) } => write!(f, "키움이 응답하지 않아 연결하지 못했습니다. {at}에 다시 연결합니다"),
            KiwoomError::Interrupted { retry_at: None } => f.write_str("키움이 응답하지 않아 연결하지 못했습니다"),
            KiwoomError::TokenFile(e) => write!(
                f,
                "토큰 파일을 쓸 수 없어 키움 토큰을 발급하지 않습니다({e}). 파일을 고치거나, 마지막 발급 요청에서 {}분이 지난 뒤 지우고 시스템 설정에서 토큰 파일을 다시 확인하세요",
                MIN_ISSUE_INTERVAL_SECS / 60
            ),
        }
    }
}

impl std::error::Error for KiwoomError {}

impl From<Halt> for KiwoomError {
    fn from(h: Halt) -> Self {
        match h {
            Halt::Rejected(failure) => KiwoomError::Stopped(failure),
            Halt::TokenFileUnreadable(e) => KiwoomError::TokenFile(e),
        }
    }
}


pub struct IssuePause {
    pub(super) inner: Arc<Inner>,
    pub(super) pause: Option<Pause>,
}

impl IssuePause {
    pub async fn arrived(&self) {
        if let Some(pause) = &self.pause {
            pause.arrived().await;
        }
    }

    pub fn release(mut self) {
        self.clear();
    }

    fn clear(&mut self) {
        drop(self.pause.take());
        self.inner.lock().pause_issue = None;
        self.inner.wake.notify_one();
    }
}

impl Drop for IssuePause {
    fn drop(&mut self) {
        self.clear();
    }
}


#[derive(Clone, Copy)]
pub(super) struct SentWith {
    pub(super) token: TokenGen,
    pub(super) rebind_gen: u64,
}

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum IssueRun {
    #[default]
    Idle,
    Preparing { rebind_gen: u64 },
    OnWire { rebind_gen: u64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum IssueKind {
    Plain,
    RevokeFirst,
}

pub(super) struct IssueSlot(pub(super) Arc<Inner>);

impl IssueSlot {
    pub(super) fn on_wire(&self, q: &mut Queue, rebind_gen: u64) {
        q.issue = IssueRun::OnWire { rebind_gen };
    }

    pub(super) fn finish(self, q: &mut Queue) {
        q.issue = IssueRun::Idle;
        std::mem::forget(self);
    }
}

impl Drop for IssueSlot {
    fn drop(&mut self) {
        self.0.lock().issue = IssueRun::Idle;
        self.0.wake.notify_one();
    }
}


impl Inner {
    pub(super) fn access_refusal(&self) -> Option<KiwoomError> {
        let access = *self.access.borrow();
        access.refusal(|| self.auth.halted().map(KiwoomError::from))
    }

    pub(super) fn reader_refusal(&self) -> Option<KiwoomError> {
        let access = *self.access.borrow();
        access.reader_refusal(|| self.auth.halted().map(KiwoomError::from))
    }


    pub(super) fn finish_issue_locked(&self, slot: IssueSlot, mut q: MutexGuard<'_, Queue>, expected_rebind_gen: u64, outcome: &Result<TokenGen, KiwoomError>) {
        if self.auth.rebind_gen() != expected_rebind_gen {
            q.drain_issue_waiters_for(expected_rebind_gen, &Err(KiwoomError::NotConnected));
        } else if let Some(halt) = self.auth.halted() {
            let err = KiwoomError::from(halt);
            q.fail_queued(&err);
            q.drain_issue_waiters_for(expected_rebind_gen, &Err(err));
        } else {
            if let Err(e) = outcome
                && self.auth.current(self.clock.now()).is_none()
            {
                q.fail_queued(e);
            }
            q.drain_issue_waiters_for(expected_rebind_gen, outcome);
        }
        slot.finish(&mut q);
        drop(q);
        self.wake.notify_one();
    }

    pub(super) fn aborted_issue_error(&self) -> KiwoomError {
        self.auth.halted().map_or(KiwoomError::NotConnected, KiwoomError::from)
    }

    pub(super) async fn issue(self: Arc<Self>, expected_rebind_gen: u64, kind: IssueKind) {
        let slot = IssueSlot(self.clone());
        if kind == IssueKind::RevokeFirst
            && let Err(error) = self.clone().revoke_current(expected_rebind_gen).await
        {
            tracing::warn!(%error, "토큰을 폐기하지 못했습니다. 그대로 발급을 요청합니다");
        }
        let access = self.access.subscribe();
        let (outcome, pending_halt) = match self.auth.begin_issue_guarded_async(self.clock.now(), expected_rebind_gen, move || !access.borrow().is_closed()).await {
            Ok(body) => {
                if self.auth.rebind_gen() != expected_rebind_gen {
                    self.finish_issue_locked(slot, self.lock(), expected_rebind_gen, &Err(KiwoomError::NotConnected));
                    return;
                }
                if let Some(halt) = self.auth.halted() {
                    (Err(KiwoomError::from(halt)), None)
                } else if let Some(refusal) = self.access_refusal() {
                    (Err(refusal), None)
                } else {
                    {
                        let mut q = self.lock();
                        if self.auth.rebind_gen() != expected_rebind_gen {
                            self.finish_issue_locked(slot, q, expected_rebind_gen, &Err(KiwoomError::NotConnected));
                            return;
                        }
                        slot.on_wire(&mut q, expected_rebind_gen);
                    }
                    let started = Instant::now();
                    let res = self.transport.send(HttpRequest { api_id: Endpoint::ISSUE, token: None, cont: None, body }).await;
                    let judged = self.judge_issue(res, started).await;
                    let mut q = self.lock();
                    let connecting = self.access.borrow().is_connecting();
                    q.upstream.issue_answered(judged.as_ref().err(), connecting, self.clock.now());
                    if self.auth.rebind_gen() != expected_rebind_gen {
                        self.finish_issue_locked(slot, q, expected_rebind_gen, &Err(KiwoomError::NotConnected));
                        return;
                    }
                    match judged {
                        Ok(generation) => {
                            q.failed_once.remove(&Endpoint::ISSUE);
                            (Ok(generation), None)
                        }
                        Err(_) if !self.auth.issue_is_for_current_key() => (Err(queue_gone(Endpoint::ISSUE)), None),
                        Err(failure) => {
                            if failure.category() == Category::RateLimit {
                                self.note_rate_limited(&mut q, &failure, None);
                            }
                            let (err, pending_halt) = self.settle(&mut q, failure);
                            (Err(err), pending_halt)
                        }
                    }
                }
            }
            Err(BeginIssueError::Aborted) => {
                if self.auth.rebind_gen() != expected_rebind_gen {
                    self.finish_issue_locked(slot, self.lock(), expected_rebind_gen, &Err(KiwoomError::NotConnected));
                    return;
                }
                (Err(self.aborted_issue_error()), None)
            }
            Err(BeginIssueError::NoKey) => (Err(KiwoomError::NotConnected), None),
            Err(BeginIssueError::Halted(halt)) => (Err(KiwoomError::from(halt)), None),
            Err(BeginIssueError::IssueInterval(until)) => (Err(KiwoomError::Gated { until, cause: GateCause::IssueInterval }), None),
            Err(BeginIssueError::File(e)) => {
                tracing::error!(error = %e, "토큰 파일에 발급 요청 시각을 쓰지 못해 발급 요청을 보내지 않습니다");
                (Err(KiwoomError::TokenFile(e)), None)
            }
        };
        if let Some(pending) = pending_halt {
            self.auth.persist_auth_block_async(pending).await;
        }
        let q = self.lock();
        self.finish_issue_locked(slot, q, expected_rebind_gen, &outcome);
    }


    pub(super) async fn revoke_current(self: Arc<Self>, expected_rebind_gen: u64) -> Result<(), KiwoomError> {
        if let Some(refusal) = self.access_refusal() {
            return Err(refusal);
        }
        let body = match self.auth.begin_revoke_async(expected_rebind_gen).await {
            Ok(Some(body)) => body,
            Ok(None) => return Ok(()),
            Err(BeginRevokeError::Aborted) => return Err(KiwoomError::NotConnected),
            Err(BeginRevokeError::Halted(halt)) => return Err(halt.into()),
            Err(BeginRevokeError::File(error)) => return Err(KiwoomError::TokenFile(error)),
        };
        self.revoke(body, expected_rebind_gen).await
    }

    async fn revoke(self: Arc<Self>, body: Secret<String>, expected_rebind_gen: u64) -> Result<(), KiwoomError> {
        let started = Instant::now();
        let res = self.transport.send(HttpRequest { api_id: Endpoint::REVOKE, token: None, cont: None, body }).await;
        let elapsed_ms = started.elapsed().as_millis() as u64;
        let judged = match res {
            Ok(resp) => error::judge(Endpoint::REVOKE, resp.status, &resp.body).map(|_| resp.status),
            Err(e) => Err(Failure::transport(Endpoint::REVOKE, e)),
        };
        let failure = match judged {
            Ok(http) => {
                tracing::info!(api_id = "au10002", elapsed_ms, http, "토큰 폐기 응답");
                return Ok(());
            }
            Err(failure) => failure,
        };
        tracing::warn!(api_id = "au10002", elapsed_ms, category = ?failure.category(), return_code = ?failure.return_code(), detail = ?failure.detail(), "토큰 폐기 응답");
        match failure.category() {
            Category::TokenInvalid => Ok(()),
            _ if self.auth.rebind_gen() != expected_rebind_gen => Err(KiwoomError::NotConnected),
            Category::AuthBlocked => {
                let (error, pending_halt) = self.settle(&mut self.lock(), failure);
                if let Some(pending) = pending_halt {
                    self.auth.persist_auth_block_async(pending).await;
                }
                Err(error)
            }
            _ => Err(KiwoomError::Failed(failure)),
        }
    }

    pub(super) fn wait_issue_interval(&self, failure: Failure) -> KiwoomError {
        let now = self.clock.now();
        KiwoomError::Gated { until: self.auth.issue_blocked_until(now).unwrap_or(now), cause: GateCause::Failure(failure) }
    }

    /// au10001 응답 판정. 본문에는 토큰이 있으므로 로그에 남기지 않는다.
    pub(super) async fn judge_issue(&self, res: Result<HttpResponse, TransportError>, started: Instant) -> Result<TokenGen, Failure> {
        let elapsed_ms = started.elapsed().as_millis() as u64;
        let resp = match res {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(api_id = "au10001", elapsed_ms, error = %e, "토큰 발급 요청이 키움에 닿지 못했습니다");
                return Err(Failure::transport(Endpoint::ISSUE, e));
            }
        };
        let judged = error::judge(Endpoint::ISSUE, resp.status, &resp.body);
        let failed = judged.as_ref().err();
        tracing::info!(
            api_id = "au10001",
            elapsed_ms,
            http = resp.status,
            category = ?failed.map(Failure::category),
            return_code = ?failed.and_then(Failure::return_code),
            detail = ?failed.and_then(Failure::detail),
            "토큰 발급 응답"
        );
        judged?;
        let bad_token = || Failure::protocol(Endpoint::ISSUE, Note::BadTokenResponse);
        let token: TokenResponse = serde_json::from_str(&resp.body).map_err(|_| bad_token())?;
        let generation = self.auth.record_issued_async(token, self.clock.now()).await.map_err(|_| bad_token())?;
        tracing::info!(generation = generation.0, "새 토큰을 받았습니다");
        Ok(generation)
    }

    pub(super) fn superseded_token(&self, q: &Queue, job: &Job, failure: &Failure) -> bool {
        if failure.category() != Category::TokenInvalid {
            return false;
        }
        let Some(sent_with) = job.sent_with else {
            return false;
        };
        let current_rebind = self.auth.rebind_gen();
        if sent_with.rebind_gen != current_rebind {
            return false;
        }
        matches!(q.issue, IssueRun::OnWire { rebind_gen } if rebind_gen == current_rebind)
            || self.auth.issued_generation().is_none_or(|issued_gen| issued_gen > sent_with.token)
    }

}
