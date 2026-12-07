use super::ai::AiQuotaKey;
use super::sqlite_new_file::private_file;
use super::sqlite_stats::StorageStats;
use super::sqlite_writer::{Batching, Durability, GroupCommit, LogKeeper, Verdict, Writer};
use super::{AccountProfile, AccountSlot, AccumulateClaim, CHANGE_CHANNEL_CAPACITY, CellSlot, ChangeSignal, ClaimOrigin, ClaimOutcome, DeviceBind, IdentityEntry, NewPendingLogin, PENDING_LOGIN_SECONDS, PendingLogin, PendingLoginSlot, ProfileUpdate, SESSION_ABSOLUTE_SECONDS, SESSION_IDLE_SECONDS, SESSION_TOUCH_SECONDS, SessionRecord, SignatureMark, SignupGate, SignupSettings, StoredLease, TermsAcceptance, TermsVersion, VaultBlobWrite, least_loaded_cell, session_expired};
use crate::config::CellPlan;
use crate::secrets::{Secret, random_bytes, sha256};
use contract::accumulate::{AccumulatePlan, AccumulateRunRecord};
use contract::device::{DeviceKeyFingerprint, DevicePublicKey};
use contract::session::LoginProvider;
use contract::ticket::{AccountId, CellId};
use contract::vault_blob::{VaultBlob, VaultBlobView};
use futures_util::future::BoxFuture;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteRow, SqliteSynchronous};
use sqlx::{Connection, Row, SqliteConnection};
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;
use tokio::sync::broadcast;

const READERS: u32 = 8;
pub(super) const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const CHECKPOINT_EVERY: Duration = Duration::from_secs(1);
const RESTART_WAL_FRAMES: i64 = 16_384;
const CACHE_SIZE_KIB: &str = "-65536";
const WAL_SIZE_LIMIT_BYTES: &str = "67108864";

#[derive(Clone)]
pub struct SqliteStore {
    pub(super) readers: SqlitePool,
    writer: Writer,
    changes: broadcast::Sender<ChangeSignal>,
}

pub(super) fn corrupt(column: &'static str) -> sqlx::Error {
    sqlx::Error::Decode(format!("{column} 값을 읽지 못했다").into())
}

pub(super) fn encode_error(error: impl std::error::Error + Send + Sync + 'static) -> sqlx::Error {
    sqlx::Error::Encode(Box::new(error))
}

pub(super) fn decode_error(error: impl std::error::Error + Send + Sync + 'static) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(error))
}

pub(super) fn account_id(bytes: Vec<u8>) -> Option<AccountId> {
    bytes.try_into().ok().map(AccountId::from_bytes)
}

fn device_key(bytes: Option<Vec<u8>>) -> Option<DevicePublicKey> {
    bytes.as_deref().and_then(DevicePublicKey::parse)
}

fn create_private_file(path: &Path) -> std::io::Result<()> {
    match private_file(path) {
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        outcome => outcome,
    }
}

async fn checkpoint(connection: &mut SqliteConnection) -> Result<i64, sqlx::Error> {
    sqlx::raw_sql("PRAGMA wal_checkpoint(PASSIVE)").fetch_one(connection).await?.try_get(1)
}

async fn checkpoint_while(mut connection: SqliteConnection, writer: LogKeeper) {
    let mut every = tokio::time::interval(CHECKPOINT_EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        every.tick().await;
        if !writer.alive() {
            break;
        }
        match checkpoint(&mut connection).await {
            Ok(frames) if frames >= RESTART_WAL_FRAMES => writer.request_restart(),
            Ok(_) => {}
            Err(error) => tracing::warn!(%error, "저장소 체크포인트에 실패했다"),
        }
    }
    let _ = connection.close().await;
}

impl SqliteStore {
    pub async fn open(path: &Path, group_commit: GroupCommit) -> Result<SqliteStore, sqlx::Error> {
        create_private_file(path)?;
        let shared = SqliteConnectOptions::new()
            .filename(path)
            .busy_timeout(BUSY_TIMEOUT)
            .foreign_keys(true)
            .pragma("temp_store", "memory")
            .pragma("cache_size", CACHE_SIZE_KIB);
        let writing = shared
            .clone()
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Full)
            .pragma("wal_autocheckpoint", "0")
            .pragma("journal_size_limit", WAL_SIZE_LIMIT_BYTES)
            .pragma("recursive_triggers", "ON");
        let mut writer = SqliteConnection::connect_with(&writing).await?;
        sqlx::migrate!("./migrations-sqlite").run(&mut writer).await?;
        let checkpointer = SqliteConnection::connect_with(&shared).await?;
        let readers = SqlitePoolOptions::new().max_connections(READERS).connect_with(shared.read_only(true)).await?;
        let changes = broadcast::channel(CHANGE_CHANNEL_CAPACITY).0;
        let writer = Writer::start(writer, writing, group_commit, changes.clone());
        tokio::spawn(checkpoint_while(checkpointer, writer.log_keeper()));
        let store = SqliteStore { readers, writer, changes };
        store.finish_closures().await?;
        Ok(store)
    }

    pub(super) async fn synced<T, F>(&self, work: F) -> Result<T, sqlx::Error>
    where
        T: Send + 'static,
        F: for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<T>, sqlx::Error>> + Send + 'static,
    {
        self.writer.submit(Durability::Synced, Batching::Grouped, work).await
    }

    pub(super) async fn relaxed<T, F>(&self, work: F) -> Result<T, sqlx::Error>
    where
        T: Send + 'static,
        F: for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<T>, sqlx::Error>> + Send + 'static,
    {
        self.writer.submit(Durability::Relaxed, Batching::Grouped, work).await
    }

    pub(super) async fn alone<T, F>(&self, work: F) -> Result<T, sqlx::Error>
    where
        T: Send + 'static,
        F: for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<T>, sqlx::Error>> + Send + 'static,
    {
        self.writer.submit(Durability::Synced, Batching::Alone, work).await
    }

    pub fn stats(&self) -> StorageStats {
        self.writer.stats()
    }

    pub fn subscribe_changes(&self) -> broadcast::Receiver<ChangeSignal> {
        self.changes.subscribe()
    }

    pub async fn purge_expired(&self, now: i64) -> Result<(), sqlx::Error> {
        self.relaxed(move |connection| {
            Box::pin(async move {
                sqlx::query("DELETE FROM pending_logins WHERE expires_at <= $1").bind(now).execute(&mut *connection).await?;
                sqlx::query("DELETE FROM sessions WHERE last_used_at <= $1 OR created_at <= $2")
                    .bind(now - SESSION_IDLE_SECONDS)
                    .bind(now - SESSION_ABSOLUTE_SECONDS)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await?;
        self.finish_closures().await
    }

    pub async fn insert_pending_login(&self, pending: NewPendingLogin<'_>, now: i64, limit: u32) -> Result<PendingLoginSlot, sqlx::Error> {
        let idp_state = pending.idp_state.to_owned();
        let provider = pending.provider;
        let browser_hash = sha256(pending.browser_secret);
        let nonce = pending.nonce.to_owned();
        let verifier = pending.idp_code_verifier.map(|verifier| Secret::new(verifier.to_owned()));
        self.synced(move |connection| {
            Box::pin(async move {
                let inserted = sqlx::query(
                    "INSERT INTO pending_logins (idp_state, provider, browser_hash, nonce, idp_code_verifier, expires_at) SELECT $1, $2, $3, $4, $5, $6 WHERE (SELECT COUNT(*) FROM pending_logins WHERE expires_at > $7) < $8 ON CONFLICT (idp_state) DO NOTHING",
                )
                .bind(idp_state)
                .bind(provider.as_str())
                .bind(browser_hash)
                .bind(nonce)
                .bind(verifier.as_ref().map(|verifier| verifier.expose().to_owned()))
                .bind(now + PENDING_LOGIN_SECONDS)
                .bind(now)
                .bind(i64::from(limit))
                .execute(&mut *connection)
                .await?
                .rows_affected();
                Ok(Verdict::Commit(if inserted == 1 { PendingLoginSlot::Granted } else { PendingLoginSlot::Full }))
            })
        })
        .await
    }

    pub async fn take_pending_login(&self, provider: LoginProvider, idp_state: &str, browser_secret: &str, now: i64) -> Result<Option<PendingLogin>, sqlx::Error> {
        let idp_state = idp_state.to_owned();
        let browser_hash = sha256(browser_secret);
        self.synced(move |connection| {
            Box::pin(async move {
                let row = sqlx::query("DELETE FROM pending_logins WHERE idp_state = $1 AND provider = $2 AND browser_hash = $3 AND expires_at > $4 RETURNING nonce, idp_code_verifier")
                    .bind(idp_state)
                    .bind(provider.as_str())
                    .bind(browser_hash)
                    .bind(now)
                    .fetch_optional(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(row.map(|row| PendingLogin { nonce: row.get("nonce"), idp_code_verifier: row.get::<Option<String>, _>("idp_code_verifier").map(Secret::new) })))
            })
        })
        .await
    }

    pub async fn account_for_identity(&self, provider: LoginProvider, subject: &str, now: i64, max_accounts: u32) -> Result<AccountSlot, sqlx::Error> {
        const FIND: &str = "SELECT account_id FROM identities WHERE provider = $1 AND subject = $2";
        let existing: Option<Vec<u8>> = sqlx::query_scalar(FIND).bind(provider.as_str()).bind(subject).fetch_optional(&self.readers).await?;
        if let Some(account) = existing.and_then(account_id) {
            return Ok(AccountSlot::Existing(account));
        }
        let subject = subject.to_owned();
        self.synced(move |connection| {
            Box::pin(async move {
                let existing: Option<Vec<u8>> = sqlx::query_scalar(FIND).bind(provider.as_str()).bind(&subject).fetch_optional(&mut *connection).await?;
                if let Some(account) = existing.and_then(account_id) {
                    return Ok(Verdict::Commit(AccountSlot::Existing(account)));
                }
                let accounts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts").fetch_one(&mut *connection).await?;
                if accounts >= i64::from(max_accounts) {
                    return Ok(Verdict::Commit(AccountSlot::Full));
                }
                let account = AccountId::from_bytes(random_bytes());
                sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key) VALUES ($1, $2, $3, $4)")
                    .bind(account.as_bytes().as_slice())
                    .bind(provider.as_str())
                    .bind(now)
                    .bind(AiQuotaKey::derive(provider, &subject).as_bytes().as_slice())
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ($1, $2, $3)")
                    .bind(provider.as_str())
                    .bind(&subject)
                    .bind(account.as_bytes().as_slice())
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(AccountSlot::Created(account)))
            })
        })
        .await
    }

    pub async fn enter_identity(&self, provider: LoginProvider, subject: &str, now: i64, default_max_accounts: u32, terms_version: &TermsVersion) -> Result<IdentityEntry, sqlx::Error> {
        const FIND: &str = "SELECT i.account_id FROM identities i WHERE i.provider = $1 AND i.subject = $2 AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = i.account_id)";
        let existing: Option<Vec<u8>> = sqlx::query_scalar(FIND).bind(provider.as_str()).bind(subject).fetch_optional(&self.readers).await?;
        if let Some(account) = existing.and_then(account_id) {
            return Ok(IdentityEntry::Existing(account));
        }
        let subject = subject.to_owned();
        let terms_version = terms_version.as_str().to_owned();
        self.synced(move |connection| {
            Box::pin(async move {
                let existing: Option<Vec<u8>> = sqlx::query_scalar(FIND).bind(provider.as_str()).bind(&subject).fetch_optional(&mut *connection).await?;
                if let Some(account) = existing.and_then(account_id) {
                    return Ok(Verdict::Commit(IdentityEntry::Existing(account)));
                }
                let row: Option<(String, Option<i64>)> = sqlx::query_as("SELECT signup, max_accounts FROM service_settings WHERE singleton = 1").fetch_optional(&mut *connection).await?;
                let signup = match row {
                    None => SignupSettings::default(),
                    Some((gate, max_accounts)) => SignupSettings {
                        gate: SignupGate::parse(&gate).ok_or_else(|| corrupt("service_settings.signup"))?,
                        max_accounts: max_accounts.map(u32::try_from).transpose().map_err(decode_error)?,
                    },
                };
                if signup.gate == SignupGate::Paused {
                    return Ok(Verdict::Commit(IdentityEntry::Paused));
                }
                let max_accounts = signup.max_accounts.unwrap_or(default_max_accounts);
                let accounts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts").fetch_one(&mut *connection).await?;
                if accounts >= i64::from(max_accounts) {
                    return Ok(Verdict::Commit(IdentityEntry::Full));
                }
                let account = AccountId::from_bytes(random_bytes());
                sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key, terms_version, terms_accepted_at) VALUES ($1, $2, $3, $4, $5, $3)")
                    .bind(account.as_bytes().as_slice())
                    .bind(provider.as_str())
                    .bind(now)
                    .bind(AiQuotaKey::derive(provider, &subject).as_bytes().as_slice())
                    .bind(&terms_version)
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ($1, $2, $3)")
                    .bind(provider.as_str())
                    .bind(&subject)
                    .bind(account.as_bytes().as_slice())
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(IdentityEntry::Created(account)))
            })
        })
        .await
    }

    pub async fn account_count(&self) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT COUNT(*) FROM accounts").fetch_one(&self.readers).await
    }

    pub async fn account_created_at(&self, account: AccountId) -> Result<Option<i64>, sqlx::Error> {
        sqlx::query_scalar("SELECT created_at FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.readers).await
    }

    pub async fn signup_settings(&self) -> Result<SignupSettings, sqlx::Error> {
        let row: Option<(String, Option<i64>)> = sqlx::query_as("SELECT signup, max_accounts FROM service_settings WHERE singleton = 1").fetch_optional(&self.readers).await?;
        let Some((signup, max_accounts)) = row else { return Ok(SignupSettings::default()) };
        Ok(SignupSettings {
            gate: SignupGate::parse(&signup).ok_or_else(|| corrupt("service_settings.signup"))?,
            max_accounts: max_accounts.map(u32::try_from).transpose().map_err(decode_error)?,
        })
    }

    pub async fn set_signup_settings(&self, settings: SignupSettings, now: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO service_settings (singleton, signup, max_accounts, updated_at) VALUES (1, $1, $2, $3) ON CONFLICT (singleton) DO UPDATE SET signup = EXCLUDED.signup, max_accounts = EXCLUDED.max_accounts, updated_at = EXCLUDED.updated_at")
                    .bind(settings.gate.as_str())
                    .bind(settings.max_accounts.map(i64::from))
                    .bind(now)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn record_terms_acceptance(&self, account: AccountId, version: &TermsVersion, now: i64) -> Result<bool, sqlx::Error> {
        let version = version.as_str().to_owned();
        self.synced(move |connection| {
            Box::pin(async move {
                let recorded = sqlx::query("UPDATE accounts SET terms_version = $2, terms_accepted_at = $3 WHERE id = $1 AND terms_version IS NULL")
                    .bind(account.as_bytes().as_slice())
                    .bind(version)
                    .bind(now)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                Ok(Verdict::Commit(recorded == 1))
            })
        })
        .await
    }

    pub async fn terms_acceptance(&self, account: AccountId) -> Result<Option<TermsAcceptance>, sqlx::Error> {
        let row: Option<(Option<String>, Option<i64>)> = sqlx::query_as("SELECT terms_version, terms_accepted_at FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.readers).await?;
        let Some((Some(version), Some(accepted_at))) = row else { return Ok(None) };
        let version = TermsVersion::parse(&version).ok_or_else(|| corrupt("accounts.terms_version"))?;
        Ok(Some(TermsAcceptance { version, accepted_at }))
    }

    pub async fn update_profile(&self, account: AccountId, profile: ProfileUpdate) -> Result<(), sqlx::Error> {
        let (set_nickname, nickname) = profile.nickname.into_sql();
        let (set_email, email) = profile.email.into_sql();
        self.synced(move |connection| {
            Box::pin(async move {
                sqlx::query("UPDATE accounts SET nickname = CASE WHEN $2 THEN $3 ELSE nickname END, email = CASE WHEN $4 THEN $5 ELSE email END WHERE id = $1")
                    .bind(account.as_bytes().as_slice())
                    .bind(set_nickname)
                    .bind(nickname)
                    .bind(set_email)
                    .bind(email)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn insert_session(&self, session: &str, account: AccountId, now: i64) -> Result<(), sqlx::Error> {
        let hash = sha256(session);
        self.synced(move |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO sessions (token_hash, account_id, created_at, last_used_at) VALUES ($1, $2, $3, $3)")
                    .bind(hash)
                    .bind(account.as_bytes().as_slice())
                    .bind(now)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn touch_session(&self, session: &str, now: i64) -> Result<Option<SessionRecord>, sqlx::Error> {
        let hash = sha256(session);
        let row = sqlx::query("SELECT s.account_id, s.created_at, s.last_used_at, s.device_key, a.provider, a.nickname, a.email FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = $1 AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = s.account_id)")
            .bind(&hash)
            .fetch_optional(&self.readers)
            .await?;
        let Some(row) = row else { return Ok(None) };
        let created_at: i64 = row.get("created_at");
        let last_used_at: i64 = row.get("last_used_at");
        if session_expired(now, created_at, last_used_at) {
            self.relaxed(move |connection| {
                Box::pin(async move {
                    sqlx::query("DELETE FROM sessions WHERE token_hash = $1").bind(hash).execute(&mut *connection).await?;
                    Ok(Verdict::Commit(()))
                })
            })
            .await?;
            return Ok(None);
        }
        if now - last_used_at > SESSION_TOUCH_SECONDS {
            self.relaxed(move |connection| {
                Box::pin(async move {
                    sqlx::query("UPDATE sessions SET last_used_at = $1 WHERE token_hash = $2 AND last_used_at = $3")
                        .bind(now)
                        .bind(hash)
                        .bind(last_used_at)
                        .execute(&mut *connection)
                        .await?;
                    Ok(Verdict::Commit(()))
                })
            })
            .await?;
        }
        let Some(account) = account_id(row.get("account_id")) else { return Ok(None) };
        let Some(provider) = LoginProvider::parse(row.get::<&str, _>("provider")) else { return Ok(None) };
        Ok(Some(SessionRecord { account, provider, created_at, device_key: device_key(row.get("device_key")), profile: AccountProfile { nickname: row.get("nickname"), email: row.get("email") } }))
    }

    pub async fn bind_device_key(&self, session: &str, key: DevicePublicKey) -> Result<DeviceBind, sqlx::Error> {
        let hash = sha256(session);
        self.synced(move |connection| {
            Box::pin(async move {
                let bound = sqlx::query("UPDATE sessions SET device_key = $1 WHERE token_hash = $2 AND device_key IS NULL")
                    .bind(key.as_bytes().as_slice())
                    .bind(&hash)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                if bound == 1 {
                    return Ok(Verdict::Commit(DeviceBind::Bound));
                }
                let current: Option<Option<Vec<u8>>> = sqlx::query_scalar("SELECT device_key FROM sessions WHERE token_hash = $1").bind(&hash).fetch_optional(&mut *connection).await?;
                Ok(Verdict::Commit(match current.map(device_key) {
                    None => DeviceBind::NoSession,
                    Some(current) if current == Some(key) => DeviceBind::AlreadyBound,
                    Some(_) => DeviceBind::OtherKeyBound,
                }))
            })
        })
        .await
    }

    pub async fn register_device_key(&self, account: AccountId, key: DevicePublicKey, at_ms: i64) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO device_keys (account_id, fingerprint, public_key, registered_at_ms) VALUES ($1, $2, $3, $4) ON CONFLICT (account_id, fingerprint) DO NOTHING")
                    .bind(account.as_bytes().as_slice())
                    .bind(key.fingerprint().as_bytes().as_slice())
                    .bind(key.as_bytes().as_slice())
                    .bind(at_ms)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn device_key(&self, account: AccountId, fingerprint: DeviceKeyFingerprint) -> Result<Option<DevicePublicKey>, sqlx::Error> {
        let stored: Option<Vec<u8>> = sqlx::query_scalar("SELECT public_key FROM device_keys WHERE account_id = $1 AND fingerprint = $2")
            .bind(account.as_bytes().as_slice())
            .bind(fingerprint.as_bytes().as_slice())
            .fetch_optional(&self.readers)
            .await?;
        stored.map(|bytes| DevicePublicKey::parse(&bytes).ok_or_else(|| corrupt("device_keys.public_key"))).transpose()
    }

    pub async fn put_lease(&self, account: AccountId, lease: StoredLease) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO accumulate_leases (account_id, device_key, envelope, expires_at_ms, granted_at_ms) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (account_id) DO UPDATE SET device_key = EXCLUDED.device_key, envelope = EXCLUDED.envelope, expires_at_ms = EXCLUDED.expires_at_ms, granted_at_ms = EXCLUDED.granted_at_ms")
                    .bind(account.as_bytes().as_slice())
                    .bind(lease.device_key.as_bytes().as_slice())
                    .bind(lease.envelope)
                    .bind(lease.expires_at_ms)
                    .bind(lease.granted_at_ms)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn lease(&self, account: AccountId) -> Result<Option<StoredLease>, sqlx::Error> {
        let row = sqlx::query("SELECT device_key, envelope, expires_at_ms, granted_at_ms FROM accumulate_leases WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.readers).await?;
        row.as_ref().map(stored_lease).transpose()
    }

    pub async fn leases(&self) -> Result<Vec<(AccountId, StoredLease)>, sqlx::Error> {
        let rows = sqlx::query("SELECT account_id, device_key, envelope, expires_at_ms, granted_at_ms FROM accumulate_leases").fetch_all(&self.readers).await?;
        rows.iter().map(|row| Ok((account_id(row.get("account_id")).ok_or_else(|| corrupt("accumulate_leases.account_id"))?, stored_lease(row)?))).collect()
    }

    pub async fn delete_lease(&self, account: AccountId) -> Result<bool, sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let deleted = sqlx::query("DELETE FROM accumulate_leases WHERE account_id = $1").bind(account.as_bytes().as_slice()).execute(&mut *connection).await?.rows_affected();
                Ok(Verdict::Commit(deleted == 1))
            })
        })
        .await
    }

    pub async fn vault_blob(&self, account: AccountId) -> Result<Option<VaultBlobView>, sqlx::Error> {
        let row = sqlx::query("SELECT blob, updated_at_ms FROM vault_blobs WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.readers).await?;
        row.as_ref().map(vault_blob_view).transpose()
    }

    pub async fn put_vault_blob(&self, account: AccountId, read_version: u64, blob: VaultBlob, at_ms: i64) -> Result<VaultBlobWrite, sqlx::Error> {
        let version = i64::try_from(blob.version).map_err(encode_error)?;
        let read = i64::try_from(read_version).map_err(encode_error)?;
        let body = serde_json::to_string(&blob).map_err(encode_error)?;
        self.synced(move |connection| {
            Box::pin(async move {
                let id = account.as_bytes().as_slice();
                let written = if read == 0 {
                    sqlx::query("INSERT INTO vault_blobs (account_id, version, blob, updated_at_ms) SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1) ON CONFLICT (account_id) DO NOTHING")
                        .bind(id)
                        .bind(version)
                        .bind(body)
                        .bind(at_ms)
                        .execute(&mut *connection)
                        .await?
                } else {
                    sqlx::query("UPDATE vault_blobs SET version = $2, blob = $3, updated_at_ms = $4 WHERE account_id = $1 AND version = $5").bind(id).bind(version).bind(body).bind(at_ms).bind(read).execute(&mut *connection).await?
                };
                if written.rows_affected() == 1 {
                    return Ok(Verdict::Commit(VaultBlobWrite::Written));
                }
                Ok(Verdict::Commit(VaultBlobWrite::Conflict(vault_blob_in(connection, id).await?)))
            })
        })
        .await
    }

    pub async fn delete_vault_blob(&self, account: AccountId, read_version: u64) -> Result<VaultBlobWrite, sqlx::Error> {
        let read = i64::try_from(read_version).map_err(encode_error)?;
        self.synced(move |connection| {
            Box::pin(async move {
                let id = account.as_bytes().as_slice();
                let deleted = sqlx::query("DELETE FROM vault_blobs WHERE account_id = $1 AND version = $2").bind(id).bind(read).execute(&mut *connection).await?.rows_affected();
                let outcome = if deleted == 1 { VaultBlobWrite::Written } else { VaultBlobWrite::Conflict(vault_blob_in(connection, id).await?) };
                Ok(Verdict::Commit(outcome))
            })
        })
        .await
    }

    pub async fn vault_blob_rows(&self) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT COUNT(*) FROM vault_blobs").fetch_one(&self.readers).await
    }

    pub async fn record_accumulate_run(&self, account: AccountId, record: AccumulateRunRecord) -> Result<bool, sqlx::Error> {
        let reply = serde_json::to_string(&record.reply).map_err(encode_error)?;
        self.synced(move |connection| {
            Box::pin(async move {
                let inserted = sqlx::query("INSERT INTO accumulate_runs (account_id, rule_id, run_date, at_ms, reply) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING")
                    .bind(account.as_bytes().as_slice())
                    .bind(record.rule_id.as_str())
                    .bind(&record.run_date)
                    .bind(record.at_ms)
                    .bind(reply)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                Ok(Verdict::Commit(inserted == 1))
            })
        })
        .await
    }

    pub async fn accumulate_claim(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<Option<AccumulateClaim>, sqlx::Error> {
        let row = sqlx::query(CLAIMED_PLAN).bind(account.as_bytes().as_slice()).bind(rule_id).bind(run_date).fetch_optional(&self.readers).await?;
        row.as_ref().map(decode_accumulate_claim).transpose()
    }

    pub async fn claim_accumulate_run(&self, account: AccountId, rule_id: &str, run_date: &str, claim: AccumulateClaim, stale: Option<AccumulatePlan>, at_ms: i64) -> Result<ClaimOutcome, sqlx::Error> {
        let body = serde_json::to_string(&claim.plan).map_err(encode_error)?;
        let stale = stale.map(|stale| serde_json::to_string(&stale).map_err(encode_error)).transpose()?;
        let (rule_id, run_date) = (rule_id.to_owned(), run_date.to_owned());
        self.synced(move |connection| {
            Box::pin(async move {
                match claim.origin {
                    ClaimOrigin::App => {
                        let inserted = sqlx::query("INSERT INTO accumulate_claims (account_id, rule_id, run_date, plan, origin, claimed_at_ms) VALUES ($1, $2, $3, $4, 'app', $5) ON CONFLICT (account_id, rule_id, run_date) DO NOTHING")
                            .bind(account.as_bytes().as_slice())
                            .bind(&rule_id)
                            .bind(&run_date)
                            .bind(body)
                            .bind(at_ms)
                            .execute(&mut *connection)
                            .await?
                            .rows_affected();
                        if inserted == 1 {
                            return Ok(Verdict::Commit(ClaimOutcome::Claimed(claim.plan)));
                        }
                        let row = sqlx::query(CLAIMED_PLAN).bind(account.as_bytes().as_slice()).bind(&rule_id).bind(&run_date).fetch_one(&mut *connection).await?;
                        Ok(Verdict::Commit(ClaimOutcome::OwnedByOther(decode_accumulate_claim(&row)?)))
                    }
                    ClaimOrigin::Server => {
                        sqlx::query("INSERT INTO accumulate_claims (account_id, rule_id, run_date, plan, origin, claimed_at_ms) VALUES ($1, $2, $3, $4, 'server', $5) ON CONFLICT (account_id, rule_id, run_date) DO UPDATE SET plan = EXCLUDED.plan, claimed_at_ms = EXCLUDED.claimed_at_ms WHERE accumulate_claims.origin = 'server' AND accumulate_claims.plan = $6")
                            .bind(account.as_bytes().as_slice())
                            .bind(&rule_id)
                            .bind(&run_date)
                            .bind(body)
                            .bind(at_ms)
                            .bind(stale)
                            .execute(&mut *connection)
                            .await?;
                        let row = sqlx::query(CLAIMED_PLAN).bind(account.as_bytes().as_slice()).bind(&rule_id).bind(&run_date).fetch_one(&mut *connection).await?;
                        let existing = decode_accumulate_claim(&row)?;
                        if existing.origin == ClaimOrigin::Server {
                            Ok(Verdict::Commit(ClaimOutcome::Claimed(existing.plan)))
                        } else {
                            Ok(Verdict::Commit(ClaimOutcome::OwnedByOther(existing)))
                        }
                    }
                }
            })
        })
        .await
    }

    pub async fn release_app_accumulate_claim(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<bool, sqlx::Error> {
        let (rule_id, run_date) = (rule_id.to_owned(), run_date.to_owned());
        self.synced(move |connection| {
            Box::pin(async move {
                let deleted = sqlx::query("DELETE FROM accumulate_claims WHERE account_id = $1 AND rule_id = $2 AND run_date = $3 AND origin = 'app' AND NOT EXISTS (SELECT 1 FROM accumulate_runs WHERE account_id = $1 AND rule_id = $2 AND run_date = $3)")
                    .bind(account.as_bytes().as_slice())
                    .bind(&rule_id)
                    .bind(&run_date)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                Ok(Verdict::Commit(deleted == 1))
            })
        })
        .await
    }

    pub async fn accumulate_run_recorded(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<bool, sqlx::Error> {
        let found: Option<i64> = sqlx::query_scalar("SELECT at_ms FROM accumulate_runs WHERE account_id = $1 AND rule_id = $2 AND run_date = $3").bind(account.as_bytes().as_slice()).bind(rule_id).bind(run_date).fetch_optional(&self.readers).await?;
        Ok(found.is_some())
    }

    pub async fn accumulate_runs(&self, account: AccountId, limit: usize) -> Result<Vec<AccumulateRunRecord>, sqlx::Error> {
        let rows = sqlx::query("SELECT rule_id, run_date, at_ms, reply FROM accumulate_runs WHERE account_id = $1 ORDER BY at_ms DESC, rule_id DESC LIMIT $2")
            .bind(account.as_bytes().as_slice())
            .bind(i64::try_from(limit).unwrap_or(i64::MAX))
            .fetch_all(&self.readers)
            .await?;
        rows.iter()
            .map(|row| {
                let rule_id: String = row.get("rule_id");
                Ok(AccumulateRunRecord {
                    rule_id: contract::accumulate::AccumulateRuleId::parse(&rule_id).map_err(|_| corrupt("accumulate_runs.rule_id"))?,
                    run_date: row.get("run_date"),
                    at_ms: row.get("at_ms"),
                    reply: serde_json::from_str(row.get::<&str, _>("reply")).map_err(decode_error)?,
                })
            })
            .collect()
    }

    pub async fn advance_mark(&self, session: &str, mark: SignatureMark, signed_at_ms: i64) -> Result<bool, sqlx::Error> {
        let statement = match mark {
            SignatureMark::Ticket => "UPDATE sessions SET last_ticket_signed_at_ms = $1 WHERE token_hash = $2 AND last_ticket_signed_at_ms < $1",
            SignatureMark::Vault => "UPDATE sessions SET last_vault_signed_at_ms = $1 WHERE token_hash = $2 AND last_vault_signed_at_ms < $1",
        };
        let hash = sha256(session);
        self.synced(move |connection| {
            Box::pin(async move {
                let advanced = sqlx::query(statement).bind(signed_at_ms).bind(hash).execute(&mut *connection).await?.rows_affected();
                Ok(Verdict::Commit(advanced == 1))
            })
        })
        .await
    }

    pub async fn claim_refusal_audit(&self, session: &str, now_ms: i64, window_ms: i64) -> Result<bool, sqlx::Error> {
        let hash = sha256(session);
        self.relaxed(move |connection| {
            Box::pin(async move {
                let claimed = sqlx::query("UPDATE sessions SET last_refusal_audit_ms = $1 WHERE token_hash = $2 AND last_refusal_audit_ms <= $3")
                    .bind(now_ms)
                    .bind(hash)
                    .bind(now_ms.saturating_sub(window_ms))
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                Ok(Verdict::Commit(claimed == 1))
            })
        })
        .await
    }

    pub async fn revoke_session(&self, session: &str) -> Result<(), sqlx::Error> {
        let hash = sha256(session);
        self.synced(move |connection| {
            Box::pin(async move {
                sqlx::query("DELETE FROM sessions WHERE token_hash = $1").bind(hash).execute(&mut *connection).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn assigned_cell(&self, account: AccountId) -> Result<Option<CellId>, sqlx::Error> {
        let cell: Option<i64> = sqlx::query_scalar(ASSIGNED_CELL).bind(account.as_bytes().as_slice()).fetch_optional(&self.readers).await?;
        cell.map(|cell| u16::try_from(cell).map(CellId).map_err(decode_error)).transpose()
    }

    pub async fn assign_cell(&self, account: AccountId, plan: CellPlan) -> Result<CellSlot, sqlx::Error> {
        if let Some(cell) = self.assigned_cell(account).await?.filter(|cell| cell.0 < plan.cells()) {
            return Ok(CellSlot::Assigned(cell));
        }
        self.synced(move |connection| {
            Box::pin(async move {
                let id = account.as_bytes().as_slice();
                let existing: Option<i64> = sqlx::query_scalar(ASSIGNED_CELL).bind(id).fetch_optional(&mut *connection).await?;
                if let Some(cell) = existing.and_then(|cell| u16::try_from(cell).ok()).filter(|cell| *cell < plan.cells()) {
                    return Ok(Verdict::Commit(CellSlot::Assigned(CellId(cell))));
                }
                let rows: Vec<(i64, i64)> = sqlx::query_as("SELECT cell, COUNT(*) FROM account_cells WHERE account_id <> $1 GROUP BY cell").bind(id).fetch_all(&mut *connection).await?;
                let load: HashMap<i64, i64> = rows.into_iter().collect();
                let Some(cell) = least_loaded_cell(plan, |cell| load.get(&i64::from(cell.0)).map_or(0, |count| u32::try_from(*count).unwrap_or(u32::MAX))) else {
                    return Ok(Verdict::Commit(CellSlot::Full));
                };
                sqlx::query("INSERT INTO account_cells (account_id, cell) VALUES ($1, $2) ON CONFLICT (account_id) DO UPDATE SET cell = EXCLUDED.cell")
                    .bind(id)
                    .bind(i64::from(cell.0))
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(CellSlot::Assigned(cell)))
            })
        })
        .await
    }
}

const CLAIMED_PLAN: &str = "SELECT plan, origin FROM accumulate_claims WHERE account_id = $1 AND rule_id = $2 AND run_date = $3";
const ASSIGNED_CELL: &str = "SELECT cell FROM account_cells WHERE account_id = $1";

fn decode_accumulate_claim(row: &SqliteRow) -> Result<AccumulateClaim, sqlx::Error> {
    let plan = serde_json::from_str(row.get::<&str, _>("plan")).map_err(decode_error)?;
    let origin = ClaimOrigin::parse(row.get::<&str, _>("origin")).ok_or_else(|| corrupt("accumulate_claims.origin"))?;
    Ok(AccumulateClaim { plan, origin })
}

fn stored_lease(row: &SqliteRow) -> Result<StoredLease, sqlx::Error> {
    let device_key: Vec<u8> = row.get("device_key");
    let device_key = device_key.try_into().map_err(|_| corrupt("accumulate_leases.device_key"))?;
    Ok(StoredLease { device_key: DeviceKeyFingerprint::from_bytes(device_key), envelope: row.get("envelope"), expires_at_ms: row.get("expires_at_ms"), granted_at_ms: row.get("granted_at_ms") })
}

fn vault_blob_view(row: &SqliteRow) -> Result<VaultBlobView, sqlx::Error> {
    let blob = serde_json::from_str(row.get::<&str, _>("blob")).map_err(decode_error)?;
    Ok(VaultBlobView { blob, updated_at_ms: row.get("updated_at_ms") })
}

async fn vault_blob_in(connection: &mut SqliteConnection, account: &[u8]) -> Result<Option<VaultBlobView>, sqlx::Error> {
    let row = sqlx::query("SELECT blob, updated_at_ms FROM vault_blobs WHERE account_id = $1").bind(account).fetch_optional(connection).await?;
    row.as_ref().map(vault_blob_view).transpose()
}
