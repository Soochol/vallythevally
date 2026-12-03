//! 토큰의 단일 소유자(backend.md §4.1, ADR 0004). 발급 요청은 대기열이 보내고, 이 모듈은 상태와 규칙만 가진다.

use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};

use domain::{KstTime, TimeOfDay};
use serde::Serialize;
use tokio::sync::watch;

use super::error::{Category, CodeKey, Failure};
use super::token_file::{FileError, KeyRecords, RecordFile, Saved, SavedAuthBlock, SavedToken, TokenFile, credential_id};
use super::wire::{TokenResponse, parse_kst_datetime};
use crate::config::Secret;

/// 토큰이 다시 발급될 때마다 1씩 는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct TokenGen(pub u64);

/// 만료까지 이만큼도 안 남았으면 안전장치로 다시 발급한다.
const EXPIRY_MARGIN_SECS: i64 = 10 * 60;
/// 발급 요청 사이를 이만큼 띄운다. 반복 발급은 계정 단위 8050 잠금을 부른다(ADR 0004).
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
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BeginIssueError {
    NoKey,
    File(FileError),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    Halted(Halt),
    /// au10001 응답에 토큰이나 만료 시각이 없다.
    BadTokenResponse,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialSummary {
    pub app_key_tail: Option<String>,
    pub credential_prefix: String,
}

struct Issued {
    token: Secret<String>,
    issued_at: KstTime,
    expires_at: KstTime,
    generation: TokenGen,
}

struct Credentials {
    app_key: Secret<String>,
    app_secret: Secret<String>,
    id: String,
}

impl Credentials {
    fn new(app_key: Secret<String>, app_secret: Secret<String>) -> Self {
        let id = credential_id(app_key.expose());
        Credentials { app_key, app_secret, id }
    }
}

#[derive(Default)]
struct State {
    credentials: Option<Credentials>,
    issuing_for: Option<String>,
    issued: Option<Issued>,
    last_request_at: Option<KstTime>,
    /// 토큰 무효 응답을 받아 다시 발급해야 한다.
    stale: bool,
    issued_count: u64,
    disconnected: bool,
    disconnect_seq: u64,
    auth_block: Option<SavedAuthBlock>,
    file: Option<TokenFile>,
}

impl State {
    fn records(&self) -> Option<(RecordFile, KeyRecords)> {
        let (file, credentials) = (self.file.as_ref()?, self.credentials.as_ref()?);
        let records = KeyRecords {
            credential: credentials.id.clone(),
            last_request_at: self.last_request_at.map_or(0, KstTime::unix),
            disconnected: self.disconnected,
            auth_block: self.auth_block.clone(),
        };
        Some((file.records_for(&credentials.id), records))
    }

    fn token_snapshot(&self) -> Option<(TokenFile, Saved)> {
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

    fn adopt_legacy_records(&self) {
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
    state: State,
    halt: Option<Halt>,
}

pub struct PendingClearCredentials {
    records: Option<(RecordFile, KeyRecords)>,
    token: Option<(TokenFile, Saved)>,
}

struct AuthInner {
    state: Mutex<State>,
    file_lock: Mutex<()>,
    halted: watch::Sender<Option<Halt>>,
}

impl AuthInner {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().expect("auth 잠금")
    }

    fn lock_file(&self) -> MutexGuard<'_, ()> {
        self.file_lock.lock().expect("auth 파일 잠금")
    }

    fn halted(&self) -> Option<Halt> {
        self.halted.borrow().clone()
    }

    fn save_records_payload(payload: Option<(RecordFile, KeyRecords)>) -> Result<(), FileError> {
        match payload {
            Some((file, records)) => file.save(&records),
            None => Ok(()),
        }
    }

    fn save_token_payload(payload: Option<(TokenFile, Saved)>) -> Result<(), FileError> {
        match payload {
            Some((file, saved)) => file.save(&saved),
            None => Ok(()),
        }
    }

    fn persist_blocking(&self) {
        let _io = self.lock_file();
        let (records, token) = {
            let st = self.lock();
            (st.records(), st.token_snapshot())
        };
        if let Err(e) = Self::save_records_payload(records).and_then(|()| Self::save_token_payload(token)) {
            tracing::warn!(error = %e, "토큰 파일에 현재 앱키를 적지 못했습니다");
        }
    }

    fn mark_disconnected_in_memory(&self) -> Option<(u64, bool)> {
        let mut st = self.lock();
        st.credentials.as_ref()?;
        let previous = std::mem::replace(&mut st.disconnected, true);
        st.disconnect_seq = st.disconnect_seq.wrapping_add(1);
        Some((st.disconnect_seq, previous))
    }

    fn persist_disconnected_blocking(&self, expected_seq: u64, previous: bool) {
        let _io = self.lock_file();
        let records = {
            let st = self.lock();
            if st.disconnect_seq != expected_seq || st.credentials.is_none() {
                return;
            }
            st.records()
        };
        if let Err(e) = Self::save_records_payload(records) {
            tracing::warn!(error = %e, "끊어 둔 기록을 파일에 쓰지 못했습니다. 다시 켜면 자동으로 연결합니다");
            let mut st = self.lock();
            if st.disconnect_seq == expected_seq {
                st.disconnected = previous;
            }
        }
    }

    fn clear_connect_records_if_seq_blocking(&self, expected_seq: u64) {
        let _io = self.lock_file();
        let (previous, records) = {
            let mut st = self.lock();
            if st.disconnect_seq != expected_seq || (!st.disconnected && st.auth_block.is_none()) {
                return;
            }
            let previous = (std::mem::take(&mut st.disconnected), st.auth_block.take());
            (previous, st.records())
        };
        if let Err(e) = Self::save_records_payload(records) {
            tracing::warn!(error = %e, "연결했으니 끊어 둔 기록과 인증 차단 기록을 지워야 하는데 파일에 쓰지 못했습니다");
            let mut st = self.lock();
            if st.disconnect_seq == expected_seq {
                (st.disconnected, st.auth_block) = previous;
            }
        }
    }

    fn try_clear_connect_records_in_memory(&self, expected_seq: u64) -> bool {
        let mut st = self.lock();
        if st.file.is_some() {
            return false;
        }
        if st.disconnect_seq == expected_seq {
            st.disconnected = false;
            st.auth_block = None;
        }
        true
    }

    fn replace_credentials_blocking(&self, app_key: Secret<String>, app_secret: Secret<String>) {
        let next = Credentials::new(app_key, app_secret);
        let _io = self.lock_file();
        let (same_key, file) = {
            let st = self.lock();
            let same = st.credentials.as_ref().is_some_and(|c| c.id == next.id);
            (same, (!same).then(|| st.file.clone()).flatten())
        };
        let loaded = file.and_then(|f| read_state(&f, Some(&next.id)).ok());
        let records = {
            let mut st = self.lock();
            let same_key = same_key && st.credentials.as_ref().is_some_and(|c| c.id == next.id);
            if !same_key {
                st.issued = None;
                st.stale = false;
                if let Some(mut loaded) = loaded {
                    carry_replaced_records(&loaded, &mut st);
                    if let Some(mut issued) = loaded.issued.take() {
                        st.issued_count += 1;
                        issued.generation = TokenGen(st.issued_count);
                        st.issued = Some(issued);
                    }
                }
            }
            st.credentials = Some(next);
            let released_block = st.auth_block.as_ref().is_some_and(|block| block.detail != CodeKey::Rest(8050));
            if released_block {
                st.auth_block = None;
            }
            if !same_key || released_block || st.disconnected {
                st.disconnected = false;
                st.records()
            } else {
                None
            }
        };
        if let Err(e) = Self::save_records_payload(records) {
            tracing::warn!(error = %e, "키를 저장하면서 새 앱키의 기록을 파일에 쓰지 못했습니다");
        }
    }

    fn clear_credentials_in_memory(&self) -> PendingClearCredentials {
        let mut st = self.lock();
        let records = if st.disconnected {
            st.disconnected = false;
            st.records()
        } else {
            None
        };
        st.credentials = None;
        st.issued = None;
        st.stale = false;
        let token = if matches!(self.halted(), Some(Halt::TokenFileUnreadable(_))) {
            None
        } else {
            st.token_snapshot()
        };
        PendingClearCredentials { records, token }
    }

    fn clear_credentials_blocking(&self) {
        let _io = self.lock_file();
        let pending = self.clear_credentials_in_memory();
        self.write_cleared_credentials(pending.records, pending.token);
    }

    fn write_cleared_credentials(&self, clear_records: Option<(RecordFile, KeyRecords)>, token: Option<(TokenFile, Saved)>) {
        if let Err(e) = Self::save_records_payload(clear_records) {
            tracing::warn!(error = %e, "키를 지우면서 끊어 둔 기록을 파일에서 지우지 못했습니다");
        }
        if let Err(e) = Self::save_token_payload(token) {
            tracing::error!(error = %e, "토큰 파일에서 토큰을 비우지 못했습니다");
        }
    }

    fn recheck_token_file_blocking(&self) -> Result<(), FileError> {
        if !matches!(self.halted(), Some(Halt::TokenFileUnreadable(_))) {
            return Ok(());
        }
        let _io = self.lock_file();
        if !matches!(self.halted(), Some(Halt::TokenFileUnreadable(_))) {
            return Ok(());
        }
        let (file, credential) = {
            let st = self.lock();
            match &st.file {
                Some(file) => (file.clone(), st.credentials.as_ref().map(|c| c.id.clone())),
                None => return Ok(()),
            }
        };
        match read_state(&file, credential.as_deref()) {
            Ok(restored) => {
                let halt = {
                    let mut st = self.lock();
                    st.issued = restored.issued;
                    st.issued_count = restored.issued_count;
                    st.last_request_at = restored.last_request_at;
                    st.stale = false;
                    st.disconnected = restored.disconnected;
                    st.auth_block = restored.auth_block;
                    restored_halt(&st)
                };
                self.halted.send_replace(halt);
                Ok(())
            }
            Err(e) => {
                self.halted.send_replace(Some(Halt::TokenFileUnreadable(e.clone())));
                Err(e)
            }
        }
    }

    fn prepare_issue(st: &mut State, now: KstTime) -> Result<(Secret<String>, Option<KstTime>), BeginIssueError> {
        let Some(credentials) = &st.credentials else { return Err(BeginIssueError::NoKey) };
        let req = TokenRequest {
            grant_type: "client_credentials",
            appkey: credentials.app_key.expose(),
            secretkey: credentials.app_secret.expose(),
        };
        let body = Secret::new(serde_json::to_string(&req).expect("문자열만 담은 구조체"));
        st.issuing_for = Some(credentials.id.clone());
        let previous = st.last_request_at.replace(now);
        Ok((body, previous))
    }

    fn try_begin_issue_in_memory(&self, now: KstTime) -> Option<Result<Secret<String>, BeginIssueError>> {
        let mut st = self.lock();
        if st.file.is_some() {
            return None;
        }
        Some(Self::prepare_issue(&mut st, now).map(|(body, _)| body))
    }

    fn begin_issue_blocking(&self, now: KstTime) -> Result<Secret<String>, BeginIssueError> {
        let _io = self.lock_file();
        let (body, previous, records, token) = {
            let mut st = self.lock();
            let (body, previous) = Self::prepare_issue(&mut st, now)?;
            (body, previous, st.records(), st.token_snapshot())
        };
        if let Err(e) = Self::save_records_payload(records).and_then(|()| Self::save_token_payload(token)) {
            let mut st = self.lock();
            if st.last_request_at == Some(now) {
                st.last_request_at = previous;
            }
            return Err(BeginIssueError::File(e));
        }
        Ok(body)
    }

    fn persist_auth_block_blocking(&self) {
        let _io = self.lock_file();
        let records = self.lock().records();
        if let Err(e) = Self::save_records_payload(records) {
            tracing::error!(error = %e, "인증 차단을 파일에 쓰지 못했습니다. 이 프로세스에서는 멈춘 채 두지만 다시 켜면 차단이 풀립니다");
        }
    }

    fn apply_issued(st: &mut State, token: String, expires_at: KstTime, now: KstTime) -> (TokenGen, bool) {
        let still_ours = st.issuing_for.is_none() || st.credentials.as_ref().map(|c| &c.id) == st.issuing_for.as_ref();
        if !still_ours {
            tracing::warn!("토큰을 받는 동안 앱키가 바뀌어 그 토큰은 쓰지 않습니다");
            return (TokenGen(st.issued_count), false);
        }
        st.issued_count += 1;
        let generation = TokenGen(st.issued_count);
        st.issued = Some(Issued { token: Secret::new(token), issued_at: now, expires_at, generation });
        st.stale = false;
        (generation, true)
    }

    fn try_record_issued_in_memory(&self, resp: &TokenResponse, now: KstTime) -> Option<Result<TokenGen, AuthError>> {
        let expires_at = match parse_kst_datetime(&resp.expires_dt) {
            Some(expires_at) if !resp.token.is_empty() => expires_at,
            _ => return Some(Err(AuthError::BadTokenResponse)),
        };
        let mut st = self.lock();
        if st.file.is_some() {
            return None;
        }
        let (generation, _) = Self::apply_issued(&mut st, resp.token.clone(), expires_at, now);
        Some(Ok(generation))
    }

    fn record_issued_blocking(&self, resp: TokenResponse, now: KstTime) -> Result<TokenGen, AuthError> {
        let expires_at = parse_kst_datetime(&resp.expires_dt).ok_or(AuthError::BadTokenResponse)?;
        if resp.token.is_empty() {
            return Err(AuthError::BadTokenResponse);
        }
        let _io = self.lock_file();
        let (generation, token) = {
            let mut st = self.lock();
            let (generation, recorded) = Self::apply_issued(&mut st, resp.token, expires_at, now);
            if !recorded {
                return Ok(generation);
            }
            (generation, st.token_snapshot())
        };
        if let Err(e) = Self::save_token_payload(token) {
            tracing::error!(error = %e, "받은 토큰을 파일에 쓰지 못했습니다. 다시 켜면 발급 간격이 지난 뒤 새로 받습니다");
        }
        Ok(generation)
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

#[derive(Serialize)]
struct TokenRequest<'a> {
    grant_type: &'static str,
    appkey: &'a str,
    secretkey: &'a str,
}

impl KiwoomAuth {
    pub fn new(app_key: Secret<String>, app_secret: Secret<String>, file: Option<TokenFile>) -> Self {
        Self::with_credentials(Some(Credentials::new(app_key, app_secret)), file)
    }

    pub fn keyless(file: Option<TokenFile>) -> Self {
        Self::with_credentials(None, file)
    }

    fn with_credentials(credentials: Option<Credentials>, file: Option<TokenFile>) -> Self {
        let (state, halt) = loaded_state(credentials, file);
        KiwoomAuth {
            inner: Arc::new(AuthInner {
                state: Mutex::new(state),
                file_lock: Mutex::new(()),
                halted: watch::channel(halt).0,
            }),
        }
    }

    pub fn prepare_rebind(identity: Option<(Secret<String>, Secret<String>, Option<TokenFile>)>) -> PreparedRebind {
        let (state, halt) = match identity {
            Some((app_key, app_secret, file)) => loaded_state(Some(Credentials::new(app_key, app_secret)), file),
            None => loaded_state(None, None),
        };
        PreparedRebind { state, halt }
    }

    pub fn apply_rebind(&self, prepared: PreparedRebind, carry_records: bool) {
        let PreparedRebind { mut state, mut halt } = prepared;
        let mut current = self.lock();
        if carry_records && state.credentials.is_some() {
            carry_replaced_records(&current, &mut state);
            if halt.is_none() {
                halt = restored_halt(&state);
            }
        }
        state.issuing_for = current.issuing_for.take();
        state.disconnect_seq = current.disconnect_seq.wrapping_add(1);
        *current = state;
        drop(current);
        self.inner.halted.send_replace(halt);
    }

    pub fn rebind(&self, identity: Option<(Secret<String>, Secret<String>, Option<TokenFile>)>) {
        let prepared = Self::prepare_rebind(identity);
        self.apply_rebind(prepared, false);
    }

    pub fn rebind_replacing(&self, identity: Option<(Secret<String>, Secret<String>, Option<TokenFile>)>) {
        let prepared = Self::prepare_rebind(identity);
        self.apply_rebind(prepared, true);
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.inner.lock()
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

    pub fn disconnect_seq(&self) -> u64 {
        self.lock().disconnect_seq
    }

    pub fn mark_disconnected_in_memory(&self) -> Option<(u64, bool)> {
        self.inner.mark_disconnected_in_memory()
    }

    pub fn persist_disconnected(&self, expected_seq: u64, previous: bool) {
        self.inner.persist_disconnected_blocking(expected_seq, previous);
    }

    pub async fn persist_disconnected_async(&self, expected_seq: u64, previous: bool) {
        if self.lock().file.is_none() {
            return;
        }
        let inner = Arc::clone(&self.inner);
        let _ = tokio::task::spawn_blocking(move || inner.persist_disconnected_blocking(expected_seq, previous)).await;
    }

    pub fn keep_disconnected(&self) {
        if let Some((seq, previous)) = self.mark_disconnected_in_memory() {
            self.persist_disconnected(seq, previous);
        }
    }

    pub async fn keep_disconnected_async(&self) {
        if let Some((seq, previous)) = self.mark_disconnected_in_memory() {
            self.persist_disconnected_async(seq, previous).await;
        }
    }

    pub fn clear_connect_records(&self) {
        let seq = self.disconnect_seq();
        self.inner.clear_connect_records_if_seq_blocking(seq);
    }

    pub async fn clear_connect_records_async(&self) {
        let seq = self.disconnect_seq();
        self.clear_connect_records_if_seq_async(seq).await;
    }

    pub async fn clear_connect_records_if_seq_async(&self, expected_seq: u64) {
        if self.inner.try_clear_connect_records_in_memory(expected_seq) {
            return;
        }
        let inner = Arc::clone(&self.inner);
        let _ = tokio::task::spawn_blocking(move || inner.clear_connect_records_if_seq_blocking(expected_seq)).await;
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

    pub fn recheck_token_file(&self) -> Result<(), FileError> {
        self.inner.recheck_token_file_blocking()
    }

    pub async fn recheck_token_file_async(&self) -> Result<(), FileError> {
        if !matches!(self.halted(), Some(Halt::TokenFileUnreadable(_))) {
            return Ok(());
        }
        let inner = Arc::clone(&self.inner);
        match tokio::task::spawn_blocking(move || inner.recheck_token_file_blocking()).await {
            Ok(result) => result,
            Err(e) => Err(FileError::other(format_args!("토큰 파일 재확인 작업이 멈췄습니다: {e}"))),
        }
    }

    pub fn begin_issue(&self, now: KstTime) -> Result<Secret<String>, BeginIssueError> {
        self.inner.begin_issue_blocking(now)
    }

    pub async fn begin_issue_async(&self, now: KstTime) -> Result<Secret<String>, BeginIssueError> {
        if let Some(result) = self.inner.try_begin_issue_in_memory(now) {
            return result;
        }
        let inner = Arc::clone(&self.inner);
        match tokio::task::spawn_blocking(move || inner.begin_issue_blocking(now)).await {
            Ok(result) => result,
            Err(e) => Err(BeginIssueError::File(FileError::other(format_args!("토큰 발급 기록 작업이 멈췄습니다: {e}")))),
        }
    }

    pub fn issue_blocked_until(&self, now: KstTime) -> Option<KstTime> {
        let until = self.lock().last_request_at?.plus_secs(MIN_ISSUE_INTERVAL_SECS);
        (now < until).then_some(until)
    }

    /// 지금 보낼 때 쓸 토큰. 무효로 표시됐거나 만료가 가까우면 없다.
    pub fn current(&self, now: KstTime) -> Option<(Secret<String>, TokenGen)> {
        let st = self.lock();
        if st.stale || self.inner.halted.borrow().is_some() {
            return None;
        }
        let i = st.issued.as_ref()?;
        (i.expires_at.unix() - now.unix() >= EXPIRY_MARGIN_SECS).then(|| (i.token.clone(), i.generation))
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
        if self.halt_in_memory(failure, now) {
            self.inner.persist_auth_block_blocking();
        }
    }

    pub fn halt_in_memory(&self, failure: Failure, now: KstTime) -> bool {
        let needs_persist = if failure.category() == Category::AuthBlocked {
            match failure.detail() {
                Some(detail) => {
                    let mut st = self.lock();
                    st.auth_block = Some(SavedAuthBlock { detail, credential: st.credentials.as_ref().map(|c| c.id.clone()), at: now.unix() });
                    true
                }
                None => {
                    tracing::error!("인증 차단에 상세 코드가 없어 파일에 남기지 못했습니다");
                    false
                }
            }
        } else {
            false
        };
        self.inner.halted.send_replace(Some(Halt::Rejected(failure)));
        needs_persist
    }

    pub async fn persist_auth_block_async(&self) {
        if self.lock().file.is_none() {
            return;
        }
        let inner = Arc::clone(&self.inner);
        let _ = tokio::task::spawn_blocking(move || inner.persist_auth_block_blocking()).await;
    }

    pub async fn until_halted(&self) -> Halt {
        let mut rx = self.inner.halted.subscribe();
        let halt = rx.wait_for(Option::is_some).await.expect("보내는 쪽은 self가 쥐고 있다");
        halt.clone().expect("Some을 기다렸다")
    }

    pub fn record_issued(&self, resp: TokenResponse, now: KstTime) -> Result<TokenGen, AuthError> {
        self.inner.record_issued_blocking(resp, now)
    }

    pub async fn record_issued_async(&self, resp: TokenResponse, now: KstTime) -> Result<TokenGen, AuthError> {
        if let Some(result) = self.inner.try_record_issued_in_memory(&resp, now) {
            return result;
        }
        let inner = Arc::clone(&self.inner);
        match tokio::task::spawn_blocking(move || inner.record_issued_blocking(resp, now)).await {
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

    /// 매일 20:05: 지금 토큰이 그날 20:05 전에 발급된 것이면 다시 발급한다.
    pub fn due_daily_reissue(&self, now: KstTime) -> bool {
        let cutoff = KstTime::from_kst_civil(now.kst_date(), DAILY_REISSUE_AT);
        now >= cutoff && self.lock().issued.as_ref().is_none_or(|i| i.issued_at < cutoff)
    }
}

fn loaded_state(credentials: Option<Credentials>, file: Option<TokenFile>) -> (State, Option<Halt>) {
    let id = credentials.as_ref().map(|c| c.id.clone());
    let (mut state, halt) = match file.as_ref().map(|file| read_state(file, id.as_deref())) {
        None => (State::default(), None),
        Some(Ok(state)) => {
            let halt = restored_halt(&state);
            (state, halt)
        }
        Some(Err(e)) => {
            tracing::error!(error = %e, "토큰 파일을 읽지 못했습니다. 마지막 발급 요청 시각을 모르므로 조회와 토큰 발급을 멈춥니다");
            (State::default(), Some(Halt::TokenFileUnreadable(e)))
        }
    };
    state.credentials = credentials;
    state.file = file;
    if halt.is_none() || matches!(halt, Some(Halt::Rejected(_))) {
        state.adopt_legacy_records();
    }
    (state, halt)
}

fn read_state(file: &TokenFile, credential: Option<&str>) -> Result<State, FileError> {
    let saved = file.load()?;
    let records = match credential {
        Some(id) => file.records_for(id).load()?,
        None => None,
    };
    Ok(match (saved, records) {
        (None, None) => State::default(),
        (saved, records) => restore(saved.unwrap_or_default(), records, credential),
    })
}

fn restore(saved: Saved, records: Option<KeyRecords>, credential: Option<&str>) -> State {
    let ours = credential.is_some() && saved.credential.as_deref() == credential;
    if saved.token.is_some() && !ours {
        tracing::warn!("토큰 파일의 토큰은 지금 앱키로 받은 것이 아니라 쓰지 않습니다. 발급 요청 간격은 그대로 지킵니다");
    }
    let issued = saved.token.filter(|_| ours).and_then(|t| {
        let expires_at = parse_kst_datetime(&t.expires_dt);
        if expires_at.is_none() {
            tracing::warn!("토큰 파일의 만료 시각을 읽지 못해 토큰을 버립니다");
        }
        Some(Issued { token: Secret::new(t.value), issued_at: KstTime::from_unix(t.issued_at), expires_at: expires_at?, generation: TokenGen(1) })
    });
    let file_is_ours = credential.is_none() || saved.credential.is_none() || ours;
    let legacy_request_at = if file_is_ours { saved.last_request_at } else { 0 };
    let (last_request_at, disconnected, auth_block) = match records {
        Some(records) => (records.last_request_at.max(legacy_request_at), records.disconnected, records.auth_block),
        None => {
            let disconnected = credential.is_some() && saved.disconnected.as_deref() == credential;
            let auth_block = saved.auth_block.filter(|block| credential.is_some() && block.credential.as_deref().is_none_or(|owner| Some(owner) == credential));
            (legacy_request_at, disconnected, auth_block)
        }
    };
    State {
        issued_count: u64::from(issued.is_some()),
        issued,
        last_request_at: (last_request_at > 0).then(|| KstTime::from_unix(last_request_at)),
        disconnected,
        auth_block,
        ..State::default()
    }
}

fn restored_halt(state: &State) -> Option<Halt> {
    let block = state.auth_block.as_ref()?;
    tracing::warn!(detail = %block.detail, "파일에 인증 차단 기록이 있어 차단된 채로 켭니다. 키움에는 아무것도 보내지 않습니다");
    Some(Halt::Rejected(Failure::restored_auth_block(block.detail)))
}

fn carry_replaced_records(from: &State, to: &mut State) {
    to.last_request_at = to.last_request_at.max(from.last_request_at);
    let carried = from.auth_block.clone().filter(|block| block.detail == CodeKey::Rest(8050));
    to.auth_block = carried.or_else(|| to.auth_block.take());
}

pub(crate) fn format_kst_datetime(t: KstTime) -> String {
    let secs = t.kst_time_of_day().secs();
    format!("{}{:02}{:02}{:02}", t.kst_date().yyyymmdd(), secs / 3600, secs / 60 % 60, secs % 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::kst;
    use domain::KstDate;

    const KEY: &str = "FAKE-APPKEY-auth-3333";
    const SECRET: &str = "FAKE-SECRET-auth-4444";
    const TOKEN: &str = "FAKE-TOKEN-auth-5555";

    fn d(day: u8) -> KstDate {
        KstDate::new(2026, 11, day).unwrap()
    }

    fn auth() -> KiwoomAuth {
        KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), None)
    }

    fn resp(token: &str, expires: &str) -> TokenResponse {
        TokenResponse { token: token.into(), expires_dt: expires.into() }
    }

    #[test]
    fn debug_has_no_secrets() {
        let a = auth();
        a.record_issued(resp(TOKEN, "20261110090000"), kst(d(9), 9, 0, 0)).unwrap();
        let dbg = format!("{a:?}");
        for s in [KEY, SECRET, TOKEN] {
            assert!(!dbg.contains(s), "{dbg}");
        }
        let body = a.begin_issue(kst(d(9), 9, 0, 0)).unwrap();
        assert!(body.expose().contains(KEY));
        assert_eq!(format!("{body:?}"), "[가림]");
    }

    #[test]
    fn issue_body_shape() {
        let v: serde_json::Value = serde_json::from_str(auth().begin_issue(kst(d(9), 9, 0, 0)).unwrap().expose()).unwrap();
        assert_eq!(v, serde_json::json!({"grant_type": "client_credentials", "appkey": KEY, "secretkey": SECRET}));
    }

    #[test]
    fn expiry_margin_and_generations() {
        let a = auth();
        let now = kst(d(9), 9, 0, 0);
        assert!(a.needs_issue(now));
        let g1 = a.record_issued(resp(TOKEN, "20261110090000"), now).unwrap();
        assert_eq!(a.current(now).unwrap().1, g1);
        assert!(a.current(kst(d(10), 8, 50, 0)).is_some());
        assert!(a.current(kst(d(10), 8, 50, 1)).is_none(), "만료 10분 전부터는 다시 발급");
        let g2 = a.record_issued(resp("t2", "20261110090000"), now).unwrap();
        assert!(g2 > g1);
        assert!(a.record_issued(resp("", "20261110090000"), now).is_err());
        assert!(a.record_issued(resp("t", "bad"), now).is_err());
    }

    #[test]
    fn invalidate_only_marks_the_seen_generation() {
        let a = auth();
        let t0 = kst(d(9), 9, 0, 0);
        let g1 = a.record_issued(resp(TOKEN, "20261110090000"), t0).unwrap();
        a.invalidate(g1).unwrap();
        assert!(a.current(t0).is_none());
        let g2 = a.record_issued(resp("t2", "20261110090000"), t0).unwrap();
        a.invalidate(g1).unwrap();
        assert_eq!(a.current(t0).unwrap().1, g2, "옛 세대의 무효는 새 토큰을 건드리지 않는다");
        let rejected = crate::kiwoom::error::judge(crate::kiwoom::api::ApiId::Ka10081, 200, r#"{"return_code": 3, "return_msg": "[8001:앱키]"}"#).unwrap_err();
        a.halt(rejected.clone(), t0);
        assert!(!a.needs_issue(t0) && a.current(t0).is_none());
        assert_eq!(a.invalidate(g2), Err(AuthError::Halted(Halt::Rejected(rejected))));
    }

    #[test]
    fn issue_requests_are_ten_minutes_apart() {
        let a = auth();
        let t0 = kst(d(9), 9, 0, 0);
        assert_eq!(a.issue_blocked_until(t0), None);
        a.begin_issue(t0).unwrap();
        assert_eq!(a.issue_blocked_until(t0.plus_secs(599)), Some(t0.plus_secs(600)), "실패한 요청도 센다");
        assert_eq!(a.issue_blocked_until(t0.plus_secs(600)), None);
    }

    #[test]
    fn a_restart_keeps_the_token_and_the_last_request_time() {
        let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        let path = file.path().to_owned();
        let t0 = kst(d(9), 9, 0, 0);
        let first = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
        first.begin_issue(t0).unwrap();
        first.record_issued(resp(TOKEN, "20261110090000"), t0.plus_secs(1)).unwrap();
        drop(first);

        let again = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
        let later = t0.plus_secs(300);
        assert_eq!(again.current(later).map(|(t, g)| (t.expose().clone(), g)), Some((TOKEN.to_owned(), TokenGen(1))));
        assert!(!again.needs_issue(later));
        assert_eq!(again.issue_blocked_until(later), Some(t0.plus_secs(600)));
        assert!(again.current(kst(d(10), 8, 50, 1)).is_none(), "파일의 만료 시각을 따른다");
        assert!(!again.due_daily_reissue(kst(d(9), 20, 4, 0)) && again.due_daily_reissue(kst(d(9), 20, 5, 0)), "발급 시각도 이어진다");
    }

    #[test]
    fn daily_reissue_after_2005_only_for_older_tokens() {
        let a = auth();
        a.record_issued(resp(TOKEN, "20261110090000"), kst(d(9), 9, 0, 0)).unwrap();
        assert!(!a.due_daily_reissue(kst(d(9), 20, 4, 59)));
        assert!(a.due_daily_reissue(kst(d(9), 20, 5, 0)));
        a.record_issued(resp("t2", "20261110200500"), kst(d(9), 20, 5, 1)).unwrap();
        assert!(!a.due_daily_reissue(kst(d(9), 20, 15, 0)));
        assert!(a.due_daily_reissue(kst(d(10), 20, 5, 0)));
    }

    #[test]
    fn a_keyless_auth_keeps_the_request_time_and_cannot_issue() {
        let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        let t0 = kst(d(9), 9, 0, 0);
        file.save(&Saved { credential: Some(credential_id(KEY)), last_request_at: t0.unix(), ..Saved::default() }).unwrap();
        let a = KiwoomAuth::keyless(Some(file));
        assert!(!a.has_credentials());
        assert_eq!(a.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)));
        assert_eq!(a.begin_issue(t0.plus_secs(60)).unwrap_err(), BeginIssueError::NoKey);
    }

    #[test]
    fn replacing_the_key_drops_the_old_token_and_keeps_the_request_time() {
        let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        let a = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
        let t0 = kst(d(9), 9, 0, 0);
        a.begin_issue(t0).unwrap();
        a.record_issued(resp(TOKEN, "20991231000000"), t0).unwrap();
        assert!(a.current(t0).is_some());
        a.replace_credentials(Secret::new("FAKE-APPKEY-other".into()), Secret::new("other-secret".into()));
        assert!(a.current(t0).is_none(), "앱키가 바뀌면 이전 토큰은 쓰지 않는다");
        assert_eq!(a.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)));
        let body: serde_json::Value = serde_json::from_str(a.begin_issue(t0.plus_secs(700)).unwrap().expose()).unwrap();
        assert_eq!(body["appkey"], "FAKE-APPKEY-other");
        a.clear_credentials();
        assert!(!a.has_credentials() && a.current(t0).is_none());
        assert_eq!(a.issue_blocked_until(t0.plus_secs(710)), Some(t0.plus_secs(1300)));
    }

    #[test]
    fn a_token_from_another_app_key_is_dropped_with_its_request_time_and_an_unknown_ones_time_is_kept() {
        let t0 = kst(d(9), 9, 0, 0);
        for (credential, kept) in [(Some(credential_id("FAKE-APPKEY-other")), false), (None, true)] {
            let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
            let token = SavedToken { value: TOKEN.into(), expires_dt: "20991231000000".into(), issued_at: t0.unix() };
            file.save(&Saved { credential: credential.clone(), token: Some(token), last_request_at: t0.unix(), ..Saved::default() }).unwrap();
            let a = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
            let later = t0.plus_secs(60);
            assert!(a.current(later).is_none(), "{credential:?}");
            assert_eq!(a.issue_blocked_until(later), kept.then(|| t0.plus_secs(600)), "{credential:?}");
        }
    }

    #[test]
    fn records_follow_the_app_key_across_token_files() {
        let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        let path = file.path().to_owned();
        let t0 = kst(d(9), 9, 0, 0);
        let first = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
        first.begin_issue(t0).unwrap();
        first.halt(crate::kiwoom::error::judge(crate::kiwoom::api::ApiId::Au10001, 200, r#"{"return_code": 3, "return_msg": "[8050:지정단말기]"}"#).unwrap_err(), t0);
        drop(first);

        let other_file = TokenFile::new(path.with_file_name("token.other.json"), &lock);
        let moved = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(other_file));
        assert_eq!(moved.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)), "다른 토큰 파일로 옮겨도 발급 간격이 따라온다");
        assert!(moved.halted().is_some_and(|halt| halt.is_8050()), "8050 차단도 따라온다");

        let stranger = KiwoomAuth::new(Secret::new("FAKE-APPKEY-stranger".into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
        assert_eq!(stranger.issue_blocked_until(t0.plus_secs(60)), None, "같은 파일을 받아도 다른 앱키는 남의 기록을 보지 않는다");
        assert!(stranger.halted().is_none());
    }

    #[test]
    fn an_old_block_without_an_app_key_belongs_to_whoever_holds_the_file_and_a_named_one_does_not() {
        let t0 = kst(d(9), 9, 0, 0);
        let block = |credential: Option<String>| SavedAuthBlock { detail: CodeKey::Rest(8050), credential, at: t0.unix() };
        for (owner, blocked) in [(None, true), (Some(credential_id(KEY)), true), (Some(credential_id("FAKE-APPKEY-other")), false)] {
            let (_dir, _lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
            file.save(&Saved { auth_block: Some(block(owner.clone())), last_request_at: t0.unix(), ..Saved::default() }).unwrap();
            let a = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
            assert_eq!(a.halted().is_some(), blocked, "{owner:?}");
        }
    }

    #[test]
    fn records_read_from_an_old_token_file_are_kept_for_the_app_key_after_the_file_is_overwritten() {
        let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        let path = file.path().to_owned();
        let t0 = kst(d(9), 9, 0, 0);
        let block = SavedAuthBlock { detail: CodeKey::Rest(8050), credential: Some(credential_id(KEY)), at: t0.unix() };
        file.save(&Saved { credential: Some(credential_id(KEY)), last_request_at: t0.unix(), auth_block: Some(block), ..Saved::default() }).unwrap();
        let first = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
        assert!(first.halted().is_some_and(|halt| halt.is_8050()));
        first.clear_credentials();
        drop(first);

        let again = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
        assert!(again.halted().is_some_and(|halt| halt.is_8050()), "옛 파일을 비워도 앱키의 8050 차단은 남는다");
        assert_eq!(again.issue_blocked_until(t0.plus_secs(60)), Some(t0.plus_secs(600)));
    }

    #[tokio::test]
    async fn async_auth_file_operations_persist_token_disconnect_and_halt() {
        let (_dir, lock, file) = crate::kiwoom::token_file::testing::temp_token_file();
        let path = file.path().to_owned();
        let t0 = kst(d(9), 9, 0, 0);
        let auth = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(file));
        let _body = auth.begin_issue_async(t0).await.unwrap();
        let generation = auth.record_issued_async(resp("FAKE-ASYNC-TOKEN", "20261110090000"), t0).await.unwrap();
        assert_eq!(generation, TokenGen(1));
        auth.keep_disconnected_async().await;
        assert!(auth.kept_disconnected());
        let failure = crate::kiwoom::error::judge(crate::kiwoom::api::ApiId::Au10001, 200, r#"{"return_code": 3, "return_msg": "[8050:지정단말기]"}"#).unwrap_err();
        assert!(auth.halt_in_memory(failure, t0));
        auth.persist_auth_block_async().await;
        drop(auth);

        let reopened = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path.clone(), &lock)));
        assert!(reopened.kept_disconnected());
        assert!(reopened.halted().is_some_and(|halt| halt.is_8050()));
        reopened.release_8050();
        reopened.clear_connect_records_async().await;
        drop(reopened);

        let after_clear = KiwoomAuth::new(Secret::new(KEY.into()), Secret::new(SECRET.into()), Some(TokenFile::new(path, &lock)));
        assert!(!after_clear.kept_disconnected());
        assert!(after_clear.halted().is_none());
        assert_eq!(after_clear.current(t0).map(|(token, _)| token.expose().clone()), Some("FAKE-ASYNC-TOKEN".to_owned()));
    }
}
