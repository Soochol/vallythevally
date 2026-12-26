mod storage;
#[cfg(test)]
mod tests;

use std::fmt;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use domain::{KstTime, TimeOfDay};
use tokio::sync::watch;

use super::error::{Category, CodeKey, Failure};
use super::token_file::{FileError, KeyRecords, RecordFile, Saved, SavedAuthBlock, SavedToken, TokenFile, credential_id};
use super::wire::TokenResponse;
use kiwoom_core::secret::Secret;

#[derive(Debug, Clone)]
pub struct KiwoomCredentials {
    pub app_key: Secret<String>,
    pub app_secret: Secret<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct TokenGen(pub u64);

const EXPIRY_MARGIN_SECS: i64 = 10 * 60;
const DAILY_RENEWAL_EXPIRY_MARGIN_SECS: i64 = 60;
const DAILY_RENEWAL_MIN_LIFE_SECS: i64 = 24 * 60 * 60 - 5 * 60;
pub const MIN_ISSUE_INTERVAL_SECS: i64 = 10 * 60;
pub const DAILY_REISSUE_AT: TimeOfDay = match TimeOfDay::hms(20, 5, 0) {
    Some(t) => t,
    None => unreachable!(),
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Halt {
    Rejected(Failure),
    TokenFileUnreadable(FileError),
}

impl Halt {
    pub fn is_8050(&self) -> bool {
        matches!(self, Halt::Rejected(f) if f.detail() == Some(CodeKey::Rest(8050)))
    }

    pub fn is_token_rejected(&self) -> bool {
        matches!(self, Halt::Rejected(f) if f.category() == Category::TokenInvalid || matches!(f.detail(), Some(CodeKey::Rest(8005) | CodeKey::WsControl(8005))))
    }

    pub fn needs_acknowledgement(&self) -> bool {
        self.is_8050() || self.is_token_rejected()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BeginIssueError {
    NoKey,
    Aborted,
    Halted(Halt),
    IssueInterval(KstTime),
    File(FileError),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BeginRevokeError {
    Aborted,
    Halted(Halt),
    File(FileError),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    Halted(Halt),
    BadTokenResponse,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialSummary {
    pub app_key_tail: Option<String>,
    pub credential_prefix: String,
}

pub(super) struct Issued {
    pub(super) token: Secret<String>,
    pub(super) issued_at: KstTime,
    pub(super) expires_at: KstTime,
    pub(super) generation: TokenGen,
}

pub(super) struct Credentials {
    pub(super) app_key: Secret<String>,
    pub(super) app_secret: Secret<String>,
    pub(super) id: String,
}

impl Credentials {
    pub(super) fn new(app_key: Secret<String>, app_secret: Secret<String>) -> Self {
        let id = credential_id(app_key.expose());
        Credentials { app_key, app_secret, id }
    }
}

#[derive(Default)]
pub(super) struct State {
    pub(super) credentials: Option<Credentials>,
    pub(super) issuing_for: Option<String>,
    pub(super) issued: Option<Issued>,
    pub(super) last_request_at: Option<KstTime>,
    pub(super) stale: bool,
    pub(super) issued_count: u64,
    pub(super) disconnected: bool,
    pub(super) record_epoch: u64,
    pub(super) rebind_gen: u64,
    pub(super) auth_block: Option<SavedAuthBlock>,
    pub(super) file: Option<TokenFile>,
}

impl State {
    pub(super) fn records(&self) -> Option<(RecordFile, KeyRecords)> {
        let (file, credentials) = (self.file.as_ref()?, self.credentials.as_ref()?);
        let records = KeyRecords {
            credential: credentials.id.clone(),
            last_request_at: self.last_request_at.map_or(0, KstTime::unix),
            disconnected: self.disconnected,
            auth_block: self.auth_block.clone(),
        };
        Some((file.records_for(&credentials.id), records))
    }

    pub(super) fn token_snapshot(&self) -> Option<(TokenFile, Saved)> {
        let file = self.file.as_ref()?.clone();
        let saved = Saved {
            credential: self.credentials.as_ref().map(|c| c.id.clone()),
            token: self.issued.as_ref().map(|i| SavedToken {
                value: i.token.expose().clone(),
                expires_dt: format_kst_datetime(i.expires_at),
                issued_at: i.issued_at.unix(),
            }),
            last_request_at: self.credentials.as_ref().and(self.last_request_at).map_or(0, KstTime::unix),
            disconnected: None,
            auth_block: None,
        };
        Some((file, saved))
    }

    pub(super) fn issue_blocked_until(&self, now: KstTime) -> Option<KstTime> {
        let until = self.last_request_at?.plus_secs(MIN_ISSUE_INTERVAL_SECS);
        (now < until).then_some(until)
    }

    pub(super) fn adopt_legacy_records(&self) {
        let Some((file, records)) = self.records() else { return };
        let nothing_to_keep = records.last_request_at == 0 && !records.disconnected && records.auth_block.is_none();
        if nothing_to_keep || file.path().exists() {
            return;
        }
        if let Err(e) = file.save(&records) {
            tracing::warn!(error = %e, "옛 토큰 파일의 발급 간격과 차단 기록을 앱키의 기록 파일로 옮기지 못했습니다");
        }
    }
}

pub struct PreparedRebind {
    pub(super) state: State,
    pub(super) halt: Option<Halt>,
}

impl PreparedRebind {
    pub fn merge_displaced(&mut self, displaced: &DisplacedRecords) {
        if self.state.credentials.as_ref().map(|c| c.id.as_str()) != displaced.credential_id.as_deref() {
            return;
        }
        self.state.last_request_at = self.state.last_request_at.max(displaced.last_request_at);
        if let Some(block) = &displaced.auth_block
            && self.state.auth_block.is_none()
        {
            self.state.auth_block = Some(block.clone());
        }
        if self.halt.is_none() {
            self.halt = storage::restored_halt(&self.state);
        }
    }
}

pub struct DisplacedRecords {
    pub(super) credential_id: Option<String>,
    pub(super) last_request_at: Option<KstTime>,
    pub(super) auth_block: Option<SavedAuthBlock>,
}

pub struct PendingAuthBlock {
    pub(super) file: RecordFile,
    pub(super) records: KeyRecords,
}

pub struct PendingClearCredentials {
    pub(super) records: Option<(RecordFile, KeyRecords)>,
    pub(super) token: Option<(TokenFile, Saved)>,
}

pub struct PendingClearConnectRecords {
    pub(super) expected_epoch: u64,
    pub(super) previous_disconnected: bool,
    pub(super) previous_auth_block: Option<SavedAuthBlock>,
}

pub(super) struct AuthInner {
    pub(super) state: Mutex<State>,
    pub(super) file_lock: Mutex<()>,
    pub(super) halted: watch::Sender<Option<Halt>>,
    pub(super) token_updates: watch::Sender<u64>,
    pub(super) expiry_margin_secs: AtomicI64,
}

impl AuthInner {
    pub(super) fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().expect("auth 잠금")
    }

    pub(super) fn lock_file(&self) -> MutexGuard<'_, ()> {
        self.file_lock.lock().expect("auth 파일 잠금")
    }

    pub(super) fn has_file(&self) -> bool {
        self.lock().file.is_some()
    }

    pub(super) fn halted(&self) -> Option<Halt> {
        self.halted.borrow().clone()
    }

    pub(super) fn notify_token_update(&self) {
        self.token_updates.send_modify(|seq| *seq = seq.wrapping_add(1));
    }
}

pub struct KiwoomAuth {
    inner: Arc<AuthInner>,
}

impl fmt::Debug for KiwoomAuth {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let st = self.inner.lock();
        f.debug_struct("KiwoomAuth")
            .field("app_key", &st.credentials.as_ref().map(|c| &c.app_key))
            .field("app_secret", &st.credentials.as_ref().map(|c| &c.app_secret))
            .field("file", &st.file.as_ref().map(TokenFile::path))
            .field("generation", &st.issued.as_ref().map(|i| i.generation))
            .field("token", &st.issued.as_ref().map(|i| &i.token))
            .field("expires_at", &st.issued.as_ref().map(|i| i.expires_at))
            .field("last_request_at", &st.last_request_at)
            .field("stale", &st.stale)
            .field("halted", &*self.inner.halted.borrow())
            .finish()
    }
}

impl KiwoomAuth {
    pub fn new(app_key: Secret<String>, app_secret: Secret<String>, file: Option<TokenFile>) -> Self {
        Self::with_credentials(Some(Credentials::new(app_key, app_secret)), file)
    }

    pub fn keyless(file: Option<TokenFile>) -> Self {
        Self::with_credentials(None, file)
    }

    fn with_credentials(credentials: Option<Credentials>, file: Option<TokenFile>) -> Self {
        let (state, halt) = storage::loaded_state(credentials, file);
        KiwoomAuth {
            inner: Arc::new(AuthInner {
                state: Mutex::new(state),
                file_lock: Mutex::new(()),
                halted: watch::channel(halt).0,
                token_updates: watch::channel(0).0,
                expiry_margin_secs: AtomicI64::new(EXPIRY_MARGIN_SECS),
            }),
        }
    }

    async fn off_worker<T: Send + 'static>(&self, work: impl FnOnce(&AuthInner) -> T + Send + 'static) -> Result<T, tokio::task::JoinError> {
        if !self.inner.has_file() {
            return Ok(work(&self.inner));
        }
        let inner = Arc::clone(&self.inner);
        tokio::task::spawn_blocking(move || work(&inner)).await
    }

    pub fn prepare_rebind(identity: Option<(Secret<String>, Secret<String>, Option<TokenFile>)>) -> PreparedRebind {
        let (state, halt) = match identity {
            Some((app_key, app_secret, file)) => storage::loaded_state(Some(Credentials::new(app_key, app_secret)), file),
            None => storage::loaded_state(None, None),
        };
        PreparedRebind { state, halt }
    }

    pub fn apply_rebind(&self, prepared: PreparedRebind, carry_records: bool) -> DisplacedRecords {
        let PreparedRebind { mut state, mut halt } = prepared;
        let mut current = self.lock();
        let displaced = DisplacedRecords {
            credential_id: current.credentials.as_ref().map(|c| c.id.clone()),
            last_request_at: current.last_request_at,
            auth_block: current.auth_block.clone(),
        };
        if carry_records && state.credentials.is_some() {
            storage::carry_replaced_records(&current, &mut state);
            if halt.is_none() {
                halt = storage::restored_halt(&state);
            }
        }
        state.issuing_for = current.issuing_for.take();
        state.record_epoch = current.record_epoch.wrapping_add(1);
        state.rebind_gen = current.rebind_gen.wrapping_add(1);
        let has_token = state.issued.is_some();
        *current = state;
        drop(current);
        self.inner.halted.send_replace(halt);
        if has_token {
            self.inner.notify_token_update();
        }
        displaced
    }

    pub fn merge_displaced(&self, displaced: &DisplacedRecords) {
        let halt = {
            let mut st = self.lock();
            if st.credentials.as_ref().map(|c| c.id.as_str()) != displaced.credential_id.as_deref() {
                return;
            }
            st.last_request_at = st.last_request_at.max(displaced.last_request_at);
            if let Some(block) = &displaced.auth_block
                && st.auth_block.is_none()
            {
                st.auth_block = Some(block.clone());
                storage::restored_halt(&st)
            } else {
                None
            }
        };
        if let Some(halt) = halt {
            self.inner.halted.send_replace(Some(halt));
        }
    }

    pub fn rebind(&self, identity: Option<(Secret<String>, Secret<String>, Option<TokenFile>)>) {
        let prepared = Self::prepare_rebind(identity);
        self.apply_rebind(prepared, false);
    }

    pub fn rebind_replacing(&self, identity: Option<(Secret<String>, Secret<String>, Option<TokenFile>)>) {
        let prepared = Self::prepare_rebind(identity);
        self.apply_rebind(prepared, true);
    }

    pub fn flush_records_blocking(&self) {
        self.inner.flush_records_blocking();
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.inner.lock()
    }

    pub fn rebind_gen(&self) -> u64 {
        self.lock().rebind_gen
    }

    pub fn record_epoch(&self) -> u64 {
        self.lock().record_epoch
    }

    pub fn issue_is_for_current_key(&self) -> bool {
        let st = self.lock();
        st.issuing_for.is_none() || st.credentials.as_ref().map(|c| &c.id) == st.issuing_for.as_ref()
    }

    pub fn watch_halted(&self) -> watch::Receiver<Option<Halt>> {
        self.inner.halted.subscribe()
    }

    pub fn credential_summary(&self) -> Option<CredentialSummary> {
        let st = self.lock();
        let credentials = st.credentials.as_ref()?;
        let key = credentials.app_key.expose();
        let app_key_tail = (key.chars().count() >= 8).then(|| key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect());
        let credential_prefix = credentials.id.trim_start_matches("sha256:").chars().take(8).collect();
        Some(CredentialSummary { app_key_tail, credential_prefix })
    }

    pub fn token_expires_at(&self) -> Option<KstTime> {
        self.lock().issued.as_ref().map(|i| i.expires_at)
    }

    pub fn issued_at(&self) -> Option<KstTime> {
        self.lock().issued.as_ref().map(|i| i.issued_at)
    }

    pub fn has_credentials(&self) -> bool {
        self.lock().credentials.is_some()
    }

    pub fn persist(&self) {
        self.inner.persist_blocking();
    }

    pub fn kept_disconnected(&self) -> bool {
        let st = self.lock();
        st.disconnected && st.credentials.is_some()
    }

    pub fn mark_disconnected_in_memory(&self) -> Option<(u64, bool)> {
        let mut st = self.lock();
        st.credentials.as_ref()?;
        let previous = std::mem::replace(&mut st.disconnected, true);
        st.record_epoch = st.record_epoch.wrapping_add(1);
        Some((st.record_epoch, previous))
    }

    pub fn persist_disconnected(&self, expected_epoch: u64, previous: bool) {
        self.inner.persist_disconnected_blocking(expected_epoch, previous);
    }

    pub async fn persist_disconnected_async(&self, expected_epoch: u64, previous: bool) {
        let _ = self.off_worker(move |inner| inner.persist_disconnected_blocking(expected_epoch, previous)).await;
    }

    pub async fn keep_disconnected_async(&self) {
        if let Some((epoch, previous)) = self.mark_disconnected_in_memory() {
            self.persist_disconnected_async(epoch, previous).await;
        }
    }

    pub async fn clear_connect_records_async(&self) {
        let epoch = self.record_epoch();
        self.clear_connect_records_if_unchanged_async(epoch, || true).await;
    }

    pub fn clear_connect_records_in_memory(&self, expected_epoch: u64) -> Option<PendingClearConnectRecords> {
        let mut st = self.lock();
        if self.inner.halted().is_some() || st.record_epoch != expected_epoch {
            return None;
        }
        if !st.disconnected && st.auth_block.is_none() {
            return None;
        }
        let previous_disconnected = std::mem::take(&mut st.disconnected);
        let previous_auth_block = st.auth_block.take();
        st.record_epoch = st.record_epoch.wrapping_add(1);
        Some(PendingClearConnectRecords {
            expected_epoch: st.record_epoch,
            previous_disconnected,
            previous_auth_block,
        })
    }

    pub async fn persist_cleared_connect_records_async(&self, pending: PendingClearConnectRecords) {
        let _ = self
            .off_worker(move |inner| inner.persist_cleared_connect_records_blocking(pending))
            .await;
    }

    pub async fn clear_connect_records_if_unchanged_async(&self, expected_epoch: u64, still_current: impl Fn() -> bool + Send + 'static) {
        let _ = self
            .off_worker(move |inner| inner.clear_connect_records_if_unchanged_blocking(expected_epoch, still_current))
            .await;
    }

    pub fn replace_credentials(&self, app_key: Secret<String>, app_secret: Secret<String>) {
        self.inner.replace_credentials_blocking(app_key, app_secret);
    }

    pub fn clear_credentials(&self) {
        self.inner.clear_credentials_blocking();
    }

    pub fn take_clear_credentials(&self) -> PendingClearCredentials {
        self.inner.clear_credentials_in_memory()
    }

    pub fn finish_clear_credentials(&self, pending: PendingClearCredentials) {
        let _io = self.inner.lock_file();
        self.inner.write_cleared_credentials(pending.records, pending.token);
    }

    pub fn release_key_rejection(&self) {
        self.inner.halted.send_if_modified(|halt| {
            let release = matches!(halt, Some(h @ Halt::Rejected(_)) if !h.is_8050());
            if release {
                *halt = None;
            }
            release
        });
    }

    pub fn restore_halt(&self, halt: Halt) {
        self.inner.halted.send_if_modified(|current| {
            let restore = current.is_none();
            if restore {
                *current = Some(halt);
            }
            restore
        });
    }

    pub fn release_8050(&self) {
        self.inner.halted.send_if_modified(|halt| {
            let release = halt.as_ref().is_some_and(Halt::is_8050);
            if release {
                *halt = None;
            }
            release
        });
    }

    pub fn release_acknowledged(&self) {
        if self.inner.halted.borrow().as_ref().is_some_and(|halt| halt.is_token_rejected()) {
            self.lock().stale = true;
        }
        self.inner.halted.send_if_modified(|halt| {
            let release = halt.as_ref().is_some_and(Halt::needs_acknowledgement);
            if release {
                *halt = None;
            }
            release
        });
    }

    pub fn recheck_token_file(&self) -> Result<(), FileError> {
        self.inner.recheck_token_file_blocking()
    }

    pub async fn recheck_token_file_async(&self) -> Result<(), FileError> {
        if !matches!(self.halted(), Some(Halt::TokenFileUnreadable(_))) {
            return Ok(());
        }
        match self.off_worker(AuthInner::recheck_token_file_blocking).await {
            Ok(result) => result,
            Err(e) => Err(FileError::other(format_args!("토큰 파일 재확인 작업이 멈췄습니다: {e}"))),
        }
    }

    #[cfg(test)]
    pub fn begin_issue(&self, now: KstTime) -> Result<Secret<String>, BeginIssueError> {
        self.inner.begin_issue_unguarded_blocking(now)
    }

    pub async fn begin_issue_guarded_async(
        &self,
        now: KstTime,
        expected_rebind_gen: u64,
        access_open: impl Fn() -> bool + Send + 'static,
    ) -> Result<Secret<String>, BeginIssueError> {
        match self.off_worker(move |inner| inner.begin_issue_guarded_blocking(now, expected_rebind_gen, access_open)).await {
            Ok(result) => result,
            Err(e) => Err(BeginIssueError::File(FileError::other(format_args!("토큰 발급 기록 작업이 멈췄습니다: {e}")))),
        }
    }

    pub fn issue_blocked_until(&self, now: KstTime) -> Option<KstTime> {
        self.lock().issue_blocked_until(now)
    }

    pub async fn begin_revoke_async(&self, expected_rebind_gen: u64) -> Result<Option<Secret<String>>, BeginRevokeError> {
        match self.off_worker(move |inner| inner.begin_revoke_blocking(expected_rebind_gen)).await {
            Ok(result) => result,
            Err(e) => Err(BeginRevokeError::File(FileError::other(format_args!("토큰 폐기 준비 작업이 멈췄습니다: {e}")))),
        }
    }

    pub fn current(&self, now: KstTime) -> Option<(Secret<String>, TokenGen)> {
        let st = self.lock();
        if st.stale || self.inner.halted.borrow().is_some() {
            return None;
        }
        let i = st.issued.as_ref()?;
        (i.expires_at.unix() - now.unix() >= self.inner.expiry_margin_secs.load(Ordering::Relaxed)).then(|| (i.token.clone(), i.generation))
    }

    pub fn issued_generation(&self) -> Option<TokenGen> {
        self.lock().issued.as_ref().map(|i| i.generation)
    }

    pub fn needs_issue(&self, now: KstTime) -> bool {
        self.halted().is_none() && self.current(now).is_none()
    }

    pub fn halted(&self) -> Option<Halt> {
        self.inner.halted()
    }

    pub fn halt(&self, failure: Failure, now: KstTime) {
        if let Some(pending) = self.halt_in_memory(failure, now) {
            self.inner.persist_auth_block_blocking(pending);
        }
    }

    pub fn halt_in_memory(&self, failure: Failure, now: KstTime) -> Option<PendingAuthBlock> {
        let pending = if matches!(failure.category(), Category::AuthBlocked | Category::TokenInvalid) {
            match failure.detail() {
                Some(detail) => {
                    let mut st = self.lock();
                    st.auth_block = Some(SavedAuthBlock { detail, credential: st.credentials.as_ref().map(|c| c.id.clone()), at: now.unix() });
                    st.record_epoch = st.record_epoch.wrapping_add(1);
                    st.records().map(|(file, records)| PendingAuthBlock { file, records })
                }
                None => {
                    tracing::error!("인증 차단에 상세 코드가 없어 파일에 남기지 못했습니다");
                    None
                }
            }
        } else {
            None
        };
        self.inner.halted.send_replace(Some(Halt::Rejected(failure)));
        pending
    }

    pub async fn persist_auth_block_async(&self, pending: PendingAuthBlock) {
        let inner = Arc::clone(&self.inner);
        let _ = tokio::task::spawn_blocking(move || inner.persist_auth_block_blocking(pending)).await;
    }

    pub async fn until_halted(&self) -> Halt {
        let mut rx = self.inner.halted.subscribe();
        let halt = rx.wait_for(Option::is_some).await.expect("보내는 쪽은 self가 쥐고 있다");
        halt.clone().expect("Some을 기다렸다")
    }

    pub async fn wait_until_usable(&self, clock: &market_time::Clock) {
        let mut rx = self.inner.token_updates.subscribe();
        while self.current(clock.now()).is_none() {
            rx.changed().await.expect("보내는 쪽은 self가 쥐고 있다");
        }
    }

    pub fn record_issued(&self, resp: TokenResponse, now: KstTime) -> Result<TokenGen, AuthError> {
        self.inner.record_issued_blocking(resp, now)
    }

    pub async fn record_issued_async(&self, resp: TokenResponse, now: KstTime) -> Result<TokenGen, AuthError> {
        match self.off_worker(move |inner| inner.record_issued_blocking(resp, now)).await {
            Ok(result) => result,
            Err(_) => Err(AuthError::BadTokenResponse),
        }
    }

    pub fn invalidate(&self, seen: TokenGen) -> Result<(), AuthError> {
        if let Some(h) = self.halted() {
            return Err(AuthError::Halted(h));
        }
        let mut st = self.lock();
        if st.issued.as_ref().map(|i| i.generation) == Some(seen) {
            st.stale = true;
        }
        Ok(())
    }

    pub fn keep_token_until_daily_renewal(&self) {
        self.inner.expiry_margin_secs.store(DAILY_RENEWAL_EXPIRY_MARGIN_SECS, Ordering::Relaxed);
    }

    pub fn renewed_for_a_day_since(&self, cutoff: KstTime) -> bool {
        self.lock().issued.as_ref().is_some_and(|i| i.issued_at >= cutoff && i.expires_at >= cutoff.plus_secs(DAILY_RENEWAL_MIN_LIFE_SECS))
    }

    pub fn due_daily_reissue(&self, now: KstTime) -> bool {
        let cutoff = KstTime::from_kst_civil(now.kst_date(), DAILY_REISSUE_AT);
        now >= cutoff && self.lock().issued.as_ref().is_none_or(|i| i.issued_at < cutoff)
    }
}

pub(crate) fn format_kst_datetime(t: KstTime) -> String {
    let secs = t.kst_time_of_day().secs();
    format!("{}{:02}{:02}{:02}", t.kst_date().yyyymmdd(), secs / 3600, secs / 60 % 60, secs % 60)
}
