use domain::KstTime;

use super::{
    AuthError, AuthInner, BeginIssueError, BeginRevokeError, Credentials, Halt, Issued, PendingAuthBlock, PendingClearConnectRecords, PendingClearCredentials, State, TokenGen,
};
use kiwoom_core::secret::Secret;
use crate::kiwoom::error::{CodeKey, Failure};
use crate::kiwoom::token_file::{FileError, KeyRecords, RecordFile, Saved, TokenFile};
use crate::kiwoom::wire::{TokenResponse, parse_kst_datetime};

impl AuthInner {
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

    fn merge_records_for_save(file: &RecordFile, incoming: KeyRecords, preserve_existing_disconnected: bool) -> KeyRecords {
        match file.load() {
            Ok(Some(existing)) => KeyRecords {
                credential: incoming.credential,
                last_request_at: existing.last_request_at.max(incoming.last_request_at),
                disconnected: if preserve_existing_disconnected { existing.disconnected || incoming.disconnected } else { incoming.disconnected },
                auth_block: incoming.auth_block.or(existing.auth_block),
            },
            _ => incoming,
        }
    }

    pub(super) fn persist_blocking(&self) {
        let _io = self.lock_file();
        let (records, token) = {
            let st = self.lock();
            (st.records(), st.token_snapshot())
        };
        if let Err(e) = Self::save_records_payload(records).and_then(|()| Self::save_token_payload(token)) {
            tracing::warn!(error = %e, "토큰 파일에 현재 앱키를 적지 못했습니다");
        }
    }

    pub(super) fn flush_records_blocking(&self) {
        let _io = self.lock_file();
        let Some((file, records)) = self.lock().records() else { return };
        if records.last_request_at == 0 && !records.disconnected && records.auth_block.is_none() {
            return;
        }
        let merged = Self::merge_records_for_save(&file, records, false);
        if let Err(e) = file.save(&merged) {
            tracing::warn!(error = %e, "키 전환 전 인증 기록을 파일에 쓰지 못했습니다");
        }
    }

    pub(super) fn persist_disconnected_blocking(&self, expected_epoch: u64, previous: bool) {
        let _io = self.lock_file();
        let records = {
            let st = self.lock();
            if st.record_epoch != expected_epoch || st.credentials.is_none() {
                return;
            }
            st.records()
        };
        let write_result = match records {
            Some((file, records)) => {
                let merged = Self::merge_records_for_save(&file, records, false);
                file.save(&merged)
            }
            None => Ok(()),
        };
        if let Err(e) = write_result {
            tracing::warn!(error = %e, "끊어 둔 기록을 파일에 쓰지 못했습니다. 다시 켜면 자동으로 연결합니다");
            let mut st = self.lock();
            if st.record_epoch == expected_epoch {
                st.disconnected = previous;
            }
        }
    }

    pub(super) fn persist_cleared_connect_records_blocking(&self, pending: PendingClearConnectRecords) {
        let _io = self.lock_file();
        let records = {
            let st = self.lock();
            if self.halted().is_some() || st.record_epoch != pending.expected_epoch {
                return;
            }
            st.records()
        };
        if let Err(e) = Self::save_records_payload(records) {
            tracing::warn!(error = %e, "연결했으니 끊어 둔 기록과 인증 차단 기록을 지워야 하는데 파일에 쓰지 못했습니다");
            let mut st = self.lock();
            if st.record_epoch == pending.expected_epoch {
                st.disconnected = pending.previous_disconnected;
                st.auth_block = pending.previous_auth_block;
            }
        }
    }

    pub(super) fn clear_connect_records_if_unchanged_blocking(&self, expected_epoch: u64, still_current: impl Fn() -> bool) {
        let _io = self.lock_file();
        let (previous, records) = {
            let mut st = self.lock();
            if !still_current() || self.halted().is_some() || st.record_epoch != expected_epoch {
                return;
            }
            if !st.disconnected && st.auth_block.is_none() {
                return;
            }
            let previous = (std::mem::take(&mut st.disconnected), st.auth_block.take());
            (previous, st.records())
        };
        if let Err(e) = Self::save_records_payload(records) {
            tracing::warn!(error = %e, "연결했으니 끊어 둔 기록과 인증 차단 기록을 지워야 하는데 파일에 쓰지 못했습니다");
            let mut st = self.lock();
            if st.record_epoch == expected_epoch {
                (st.disconnected, st.auth_block) = previous;
            }
        }
    }

    pub(super) fn replace_credentials_blocking(&self, app_key: Secret<String>, app_secret: Secret<String>) {
        let next = Credentials::new(app_key, app_secret);
        let _io = self.lock_file();
        let (same_key, file) = {
            let st = self.lock();
            let same = st.credentials.as_ref().is_some_and(|c| c.id == next.id);
            (same, (!same).then(|| st.file.clone()).flatten())
        };
        let loaded = file.and_then(|f| read_state(&f, Some(&next.id)).ok());
        let (has_token, records) = {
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
            st.record_epoch = st.record_epoch.wrapping_add(1);
            st.rebind_gen = st.rebind_gen.wrapping_add(1);
            let released_block = st.auth_block.as_ref().is_some_and(|block| block.detail != CodeKey::Rest(8050));
            if released_block {
                st.auth_block = None;
            }
            let has_token = st.issued.is_some();
            let records = if !same_key || released_block || st.disconnected {
                st.disconnected = false;
                st.records()
            } else {
                None
            };
            (has_token, records)
        };
        if has_token {
            self.notify_token_update();
        }
        if let Err(e) = Self::save_records_payload(records) {
            tracing::warn!(error = %e, "키를 저장하면서 새 앱키의 기록을 파일에 쓰지 못했습니다");
        }
    }

    pub(super) fn clear_credentials_in_memory(&self) -> PendingClearCredentials {
        let mut st = self.lock();
        let records = if st.disconnected || st.auth_block.is_some() {
            st.disconnected = false;
            st.records()
        } else {
            None
        };
        st.credentials = None;
        st.issued = None;
        st.stale = false;
        st.record_epoch = st.record_epoch.wrapping_add(1);
        st.rebind_gen = st.rebind_gen.wrapping_add(1);
        let token = if matches!(self.halted(), Some(Halt::TokenFileUnreadable(_))) {
            None
        } else {
            st.token_snapshot()
        };
        PendingClearCredentials { records, token }
    }

    pub(super) fn clear_credentials_blocking(&self) {
        let _io = self.lock_file();
        let pending = self.clear_credentials_in_memory();
        self.write_cleared_credentials(pending.records, pending.token);
    }

    pub(super) fn write_cleared_credentials(&self, clear_records: Option<(RecordFile, KeyRecords)>, token: Option<(TokenFile, Saved)>) {
        if let Err(e) = Self::save_records_payload(clear_records) {
            tracing::warn!(error = %e, "키를 지우면서 끊어 둔 기록을 파일에서 지우지 못했습니다");
        }
        if let Err(e) = Self::save_token_payload(token) {
            tracing::error!(error = %e, "토큰 파일에서 토큰을 비우지 못했습니다");
        }
    }

    pub(super) fn recheck_token_file_blocking(&self) -> Result<(), FileError> {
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
                let (has_token, halt) = {
                    let mut st = self.lock();
                    let has_token = restored.issued.is_some();
                    st.issued = restored.issued;
                    st.issued_count = restored.issued_count;
                    st.last_request_at = restored.last_request_at;
                    st.stale = false;
                    st.disconnected = restored.disconnected;
                    st.auth_block = restored.auth_block;
                    st.record_epoch = st.record_epoch.wrapping_add(1);
                    (has_token, restored_halt(&st))
                };
                self.halted.send_replace(halt);
                if has_token {
                    self.notify_token_update();
                }
                Ok(())
            }
            Err(e) => {
                self.halted.send_replace(Some(Halt::TokenFileUnreadable(e.clone())));
                Err(e)
            }
        }
    }

    fn commit_issue_start_blocking(&self, now: KstTime, mut st: std::sync::MutexGuard<'_, State>) -> Result<Secret<String>, BeginIssueError> {
        let Some(credentials) = &st.credentials else { return Err(BeginIssueError::NoKey) };
        let body = Secret::new(kiwoom_core::wire::issue_request_body(credentials.app_key.expose(), credentials.app_secret.expose()));
        st.issuing_for = Some(credentials.id.clone());
        let previous = st.last_request_at.replace(now);
        let (expected_gen, records, token) = (st.rebind_gen, st.records(), st.token_snapshot());
        drop(st);
        if let Err(e) = Self::save_records_payload(records).and_then(|()| Self::save_token_payload(token)) {
            let mut st = self.lock();
            if st.rebind_gen == expected_gen && st.last_request_at == Some(now) {
                st.last_request_at = previous;
            }
            return Err(BeginIssueError::File(e));
        }
        Ok(body)
    }

    pub(super) fn begin_revoke_blocking(&self, expected_rebind_gen: u64) -> Result<Option<Secret<String>>, BeginRevokeError> {
        let _io = self.lock_file();
        if let Some(halt) = self.halted() {
            return Err(BeginRevokeError::Halted(halt));
        }
        let (body, held, rebind_gen, token) = {
            let mut st = self.lock();
            if st.rebind_gen != expected_rebind_gen {
                return Err(BeginRevokeError::Aborted);
            }
            let (Some(credentials), Some(issued)) = (&st.credentials, &st.issued) else { return Ok(None) };
            let body = Secret::new(kiwoom_core::wire::revoke_request_body(credentials.app_key.expose(), credentials.app_secret.expose(), issued.token.expose()));
            let held = st.issued.take();
            (body, held, st.rebind_gen, st.token_snapshot())
        };
        if let Err(e) = Self::save_token_payload(token) {
            let mut st = self.lock();
            if st.rebind_gen == rebind_gen {
                st.issued = held;
            }
            return Err(BeginRevokeError::File(e));
        }
        Ok(Some(body))
    }

    #[cfg(test)]
    pub(super) fn begin_issue_unguarded_blocking(&self, now: KstTime) -> Result<Secret<String>, BeginIssueError> {
        let _io = self.lock_file();
        let st = self.lock();
        self.commit_issue_start_blocking(now, st)
    }

    pub(super) fn begin_issue_guarded_blocking(
        &self,
        now: KstTime,
        expected_rebind_gen: u64,
        access_open: impl Fn() -> bool,
    ) -> Result<Secret<String>, BeginIssueError> {
        let _io = self.lock_file();
        let st = self.lock();
        if st.rebind_gen != expected_rebind_gen || !access_open() {
            return Err(BeginIssueError::Aborted);
        }
        if st.credentials.is_none() {
            return Err(BeginIssueError::NoKey);
        }
        if let Some(halt) = self.halted() {
            return Err(BeginIssueError::Halted(halt));
        }
        if let Some(until) = st.issue_blocked_until(now) {
            return Err(BeginIssueError::IssueInterval(until));
        }
        self.commit_issue_start_blocking(now, st)
    }

    pub(super) fn persist_auth_block_blocking(&self, pending: PendingAuthBlock) {
        let _io = self.lock_file();
        let merged = Self::merge_records_for_save(&pending.file, pending.records, true);
        if let Err(e) = pending.file.save(&merged) {
            tracing::error!(error = %e, "인증 차단을 파일에 쓰지 못했습니다. 이 프로세스에서는 멈춘 채 두지만 다시 켜면 차단이 풀립니다");
        }
    }

    pub(super) fn record_issued_blocking(&self, resp: TokenResponse, now: KstTime) -> Result<TokenGen, AuthError> {
        let expires_at = parse_kst_datetime(&resp.expires_dt).ok_or(AuthError::BadTokenResponse)?;
        if resp.token.is_empty() {
            return Err(AuthError::BadTokenResponse);
        }
        let _io = self.lock_file();
        let (generation, token) = {
            let mut st = self.lock();
            let still_ours = st.issuing_for.is_none() || st.credentials.as_ref().map(|c| &c.id) == st.issuing_for.as_ref();
            if !still_ours {
                tracing::warn!("토큰을 받는 동안 앱키가 바뀌어 그 토큰은 쓰지 않습니다");
                return Ok(TokenGen(st.issued_count));
            }
            st.issued_count += 1;
            let generation = TokenGen(st.issued_count);
            st.issued = Some(Issued { token: Secret::new(resp.token), issued_at: now, expires_at, generation });
            st.stale = false;
            (generation, st.token_snapshot())
        };
        if let Err(e) = Self::save_token_payload(token) {
            tracing::error!(error = %e, "받은 토큰을 파일에 쓰지 못했습니다. 다시 켜면 발급 간격이 지난 뒤 새로 받습니다");
        }
        self.notify_token_update();
        Ok(generation)
    }
}

pub(super) fn loaded_state(credentials: Option<Credentials>, file: Option<TokenFile>) -> (State, Option<Halt>) {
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

pub(super) fn restored_halt(state: &State) -> Option<Halt> {
    let block = state.auth_block.as_ref()?;
    tracing::warn!(detail = %block.detail, "파일에 인증 차단 기록이 있어 차단된 채로 켭니다. 키움에는 아무것도 보내지 않습니다");
    Some(Halt::Rejected(Failure::restored_auth_block(block.detail)))
}

pub(super) fn carry_replaced_records(from: &State, to: &mut State) {
    to.last_request_at = to.last_request_at.max(from.last_request_at);
    let carried = from.auth_block.clone().filter(|block| block.detail == CodeKey::Rest(8050));
    to.auth_block = carried.or_else(|| to.auth_block.take());
}
