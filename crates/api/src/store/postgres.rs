use super::ai::AiQuotaKey;
use super::{AccountProfile, AccumulateClaim, CatalogPublishOutcome, CatalogPublishVia, CatalogPublisher, CatalogVersionRecord, ClaimOrigin, ClaimOutcome, IdentityEntry, ProfileUpdate, SignatureMark, SignupGate, SignupSettings, StoredLease, TermsAcceptance, TermsVersion, VaultBlobWrite, audit_page_of, catalog_audit_event, catalog_diff_counts, AccountChange, AccountSlot, ChangeSignal, CHANGE_CHANNEL_CAPACITY, CellSlot, DocumentOutcome, KIND_FULL, page, resync_page, stored, DeviceBind, NewPendingLogin, PENDING_LOGIN_SECONDS, PendingLogin, PendingLoginSlot, SESSION_IDLE_SECONDS, SESSION_ABSOLUTE_SECONDS, SESSION_TOUCH_SECONDS, SessionRecord, least_loaded_cell, session_expired};
use crate::config::CellPlan;
use crate::documents::{Decision, DocumentRow, Mutation, decide, recreated_above};
use crate::secrets::{Secret, random_bytes, sha256};
use contract::accumulate::AccumulateRunRecord;
use contract::audit::{AuditEntry, AuditEvent, AuditHash, AuditPage, AuditRecord};
use contract::device::{DeviceKeyFingerprint, DevicePublicKey};
use contract::documents::{ACCOUNT_DOCUMENT_BYTES, MAX_ACCOUNT_DOCUMENTS, DocumentChange, DocumentChanges, DocumentKind, StoredDocument};
use contract::heatmap_catalog::{CatalogTheme, HeatmapCatalog};
use contract::session::LoginProvider;
use contract::ticket::{AccountId, CellId};
use serde::{Deserialize, Serialize};
use sqlx::postgres::{PgListener, PgPoolOptions, PgRow};
use sqlx::{PgPool, Row};
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::broadcast;

const ACCOUNT_CREATION_LOCK: i64 = 0x7469_6b6b_0001;
const CELL_ASSIGNMENT_LOCK: i64 = 0x7469_6b6b_0002;
const PENDING_LOGIN_LOCK: i64 = 0x7469_6b6b_0003;
const HEATMAP_CATALOG_LOCK: i64 = 0x7469_6b6b_0004;
const CHANGE_CHANNEL: &str = "tikk_documents";
const DOCUMENT_COLUMNS: &str = "kind, id, version, deleted, body, size, seq, updated_at_ms";

#[derive(Serialize, Deserialize)]
struct ChangeNotice {
    account: AccountId,
    change: DocumentChange,
}

#[derive(Clone)]
pub struct PgStore {
    pub(super) pool: PgPool,
    changes: broadcast::Sender<ChangeSignal>,
}

struct LoadedDocument {
    kind: DocumentKind,
    id: String,
    row: DocumentRow,
    seq: i64,
    updated_at_ms: i64,
}

fn loaded(row: &PgRow) -> Option<LoadedDocument> {
    let body = match row.get::<Option<String>, _>("body") {
        Some(text) => Some(serde_json::from_str(&text).ok()?),
        None => None,
    };
    Some(LoadedDocument {
        kind: DocumentKind::parse(row.get::<&str, _>("kind"))?,
        id: row.get("id"),
        row: DocumentRow { version: row.get("version"), deleted: row.get("deleted"), body, size: usize::try_from(row.get::<i64, _>("size")).ok()? },
        seq: row.get("seq"),
        updated_at_ms: row.get("updated_at_ms"),
    })
}

impl LoadedDocument {
    fn stored(&self) -> StoredDocument {
        stored(self.kind, &self.id, &self.row, self.updated_at_ms)
    }

    fn change(&self) -> DocumentChange {
        DocumentChange { seq: self.seq, kind: self.kind, id: self.id.clone(), version: self.row.version, deleted: self.row.deleted }
    }
}

async fn listening(pool: &PgPool) -> Result<PgListener, sqlx::Error> {
    let mut listener = PgListener::connect_with(pool).await?;
    listener.listen(CHANGE_CHANNEL).await?;
    Ok(listener)
}

async fn relay_changes(pool: PgPool, mut listener: PgListener, changes: broadcast::Sender<ChangeSignal>) {
    loop {
        match listener.try_recv().await {
            Ok(Some(notification)) => {
                if let Ok(notice) = serde_json::from_str::<ChangeNotice>(notification.payload()) {
                    let _ = changes.send(ChangeSignal::Change(AccountChange { account: notice.account, change: notice.change }));
                }
            }
            Ok(None) => {
                let _ = changes.send(ChangeSignal::Resync);
            }
            Err(error) => {
                tracing::warn!(%error, "문서 변경 알림 끊김");
                loop {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    match listening(&pool).await {
                        Ok(fresh) => {
                            listener = fresh;
                            break;
                        }
                        Err(error) => tracing::warn!(%error, "문서 변경 알림에 다시 붙지 못했다"),
                    }
                }
                let _ = changes.send(ChangeSignal::Resync);
            }
        }
    }
}

fn account_id(bytes: Vec<u8>) -> Option<AccountId> {
    bytes.try_into().ok().map(AccountId::from_bytes)
}

fn device_key(bytes: Option<Vec<u8>>) -> Option<DevicePublicKey> {
    bytes.as_deref().and_then(DevicePublicKey::parse)
}

impl PgStore {
    pub async fn connect(url: &str) -> Result<PgStore, sqlx::Error> {
        let pool = PgPoolOptions::new().max_connections(16).connect(url).await?;
        sqlx::migrate!("./migrations").run(&pool).await?;
        let changes = broadcast::channel(CHANGE_CHANNEL_CAPACITY).0;
        let listener = listening(&pool).await?;
        tokio::spawn(relay_changes(pool.clone(), listener, changes.clone()));
        Ok(PgStore { pool, changes })
    }

    pub async fn purge_expired(&self, now: i64) -> Result<(), sqlx::Error> {
        sqlx::query("DELETE FROM pending_logins WHERE expires_at <= $1").bind(now).execute(&self.pool).await?;
        sqlx::query("DELETE FROM sessions WHERE last_used_at <= $1 OR created_at <= $2")
            .bind(now - SESSION_IDLE_SECONDS)
            .bind(now - SESSION_ABSOLUTE_SECONDS)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn insert_pending_login(&self, pending: NewPendingLogin<'_>, now: i64, limit: u32) -> Result<PendingLoginSlot, sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(PENDING_LOGIN_LOCK).execute(&mut *transaction).await?;
        let inserted = sqlx::query(
            "INSERT INTO pending_logins (idp_state, provider, browser_hash, nonce, idp_code_verifier, expires_at) SELECT $1, $2, $3, $4, $5, $6 WHERE (SELECT COUNT(*) FROM pending_logins WHERE expires_at > $7) < $8 ON CONFLICT (idp_state) DO NOTHING",
        )
        .bind(pending.idp_state)
        .bind(pending.provider.as_str())
        .bind(sha256(pending.browser_secret))
        .bind(pending.nonce)
        .bind(pending.idp_code_verifier)
        .bind(now + PENDING_LOGIN_SECONDS)
        .bind(now)
        .bind(i64::from(limit))
        .execute(&mut *transaction)
        .await?
        .rows_affected();
        transaction.commit().await?;
        Ok(if inserted == 1 { PendingLoginSlot::Granted } else { PendingLoginSlot::Full })
    }

    pub async fn take_pending_login(&self, provider: LoginProvider, idp_state: &str, browser_secret: &str, now: i64) -> Result<Option<PendingLogin>, sqlx::Error> {
        let row = sqlx::query(
            "DELETE FROM pending_logins WHERE idp_state = $1 AND provider = $2 AND browser_hash = $3 AND expires_at > $4 RETURNING nonce, idp_code_verifier",
        )
        .bind(idp_state)
        .bind(provider.as_str())
        .bind(sha256(browser_secret))
        .bind(now)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(|row| PendingLogin { nonce: row.get("nonce"), idp_code_verifier: row.get::<Option<String>, _>("idp_code_verifier").map(Secret::new) }))
    }

    pub async fn account_for_identity(&self, provider: LoginProvider, subject: &str, now: i64, max_accounts: u32) -> Result<AccountSlot, sqlx::Error> {
        let find = "SELECT account_id FROM identities WHERE provider = $1 AND subject = $2";
        let existing: Option<Vec<u8>> = sqlx::query_scalar(find).bind(provider.as_str()).bind(subject).fetch_optional(&self.pool).await?;
        if let Some(account) = existing.and_then(account_id) {
            return Ok(AccountSlot::Existing(account));
        }
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(ACCOUNT_CREATION_LOCK).execute(&mut *transaction).await?;
        let existing: Option<Vec<u8>> = sqlx::query_scalar(find).bind(provider.as_str()).bind(subject).fetch_optional(&mut *transaction).await?;
        if let Some(account) = existing.and_then(account_id) {
            return Ok(AccountSlot::Existing(account));
        }
        let accounts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts").fetch_one(&mut *transaction).await?;
        if accounts >= i64::from(max_accounts) {
            return Ok(AccountSlot::Full);
        }
        let account = AccountId::from_bytes(random_bytes());
        sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key) VALUES ($1, $2, $3, $4)")
            .bind(account.as_bytes().as_slice())
            .bind(provider.as_str())
            .bind(now)
            .bind(AiQuotaKey::derive(provider, subject).as_bytes().as_slice())
            .execute(&mut *transaction)
            .await?;
        sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ($1, $2, $3)")
            .bind(provider.as_str())
            .bind(subject)
            .bind(account.as_bytes().as_slice())
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(AccountSlot::Created(account))
    }

    pub async fn enter_identity(&self, provider: LoginProvider, subject: &str, now: i64, default_max_accounts: u32, terms_version: &TermsVersion) -> Result<IdentityEntry, sqlx::Error> {
        let find = "SELECT account_id FROM identities WHERE provider = $1 AND subject = $2";
        let existing: Option<Vec<u8>> = sqlx::query_scalar(find).bind(provider.as_str()).bind(subject).fetch_optional(&self.pool).await?;
        if let Some(account) = existing.and_then(account_id) {
            return Ok(IdentityEntry::Existing(account));
        }
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(ACCOUNT_CREATION_LOCK).execute(&mut *transaction).await?;
        let existing: Option<Vec<u8>> = sqlx::query_scalar(find).bind(provider.as_str()).bind(subject).fetch_optional(&mut *transaction).await?;
        if let Some(account) = existing.and_then(account_id) {
            return Ok(IdentityEntry::Existing(account));
        }
        let row: Option<(String, Option<i64>)> = sqlx::query_as("SELECT signup, max_accounts FROM service_settings WHERE singleton").fetch_optional(&mut *transaction).await?;
        let signup = match row {
            None => SignupSettings::default(),
            Some((gate, max_accounts)) => SignupSettings {
                gate: SignupGate::parse(&gate).ok_or_else(|| corrupt("service_settings.signup"))?,
                max_accounts: max_accounts.map(u32::try_from).transpose().map_err(|error| sqlx::Error::Decode(Box::new(error)))?,
            },
        };
        if signup.gate == SignupGate::Paused {
            return Ok(IdentityEntry::Paused);
        }
        let max_accounts = signup.max_accounts.unwrap_or(default_max_accounts);
        let accounts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts").fetch_one(&mut *transaction).await?;
        if accounts >= i64::from(max_accounts) {
            return Ok(IdentityEntry::Full);
        }
        let account = AccountId::from_bytes(random_bytes());
        sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key, terms_version, terms_accepted_at) VALUES ($1, $2, $3, $4, $5, $3)")
            .bind(account.as_bytes().as_slice())
            .bind(provider.as_str())
            .bind(now)
            .bind(AiQuotaKey::derive(provider, subject).as_bytes().as_slice())
            .bind(terms_version.as_str())
            .execute(&mut *transaction)
            .await?;
        sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ($1, $2, $3)")
            .bind(provider.as_str())
            .bind(subject)
            .bind(account.as_bytes().as_slice())
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(IdentityEntry::Created(account))
    }

    pub async fn account_count(&self) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT COUNT(*) FROM accounts").fetch_one(&self.pool).await
    }

    pub async fn account_created_at(&self, account: AccountId) -> Result<Option<i64>, sqlx::Error> {
        sqlx::query_scalar("SELECT created_at FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.pool).await
    }

    pub async fn signup_settings(&self) -> Result<SignupSettings, sqlx::Error> {
        let row: Option<(String, Option<i64>)> = sqlx::query_as("SELECT signup, max_accounts FROM service_settings WHERE singleton").fetch_optional(&self.pool).await?;
        let Some((signup, max_accounts)) = row else { return Ok(SignupSettings::default()) };
        Ok(SignupSettings {
            gate: SignupGate::parse(&signup).ok_or_else(|| corrupt("service_settings.signup"))?,
            max_accounts: max_accounts.map(u32::try_from).transpose().map_err(|error| sqlx::Error::Decode(Box::new(error)))?,
        })
    }

    pub async fn set_signup_settings(&self, settings: SignupSettings, now: i64) -> Result<(), sqlx::Error> {
        sqlx::query("INSERT INTO service_settings (singleton, signup, max_accounts, updated_at) VALUES (TRUE, $1, $2, $3) ON CONFLICT (singleton) DO UPDATE SET signup = EXCLUDED.signup, max_accounts = EXCLUDED.max_accounts, updated_at = EXCLUDED.updated_at")
            .bind(settings.gate.as_str())
            .bind(settings.max_accounts.map(i64::from))
            .bind(now)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn record_terms_acceptance(&self, account: AccountId, version: &TermsVersion, now: i64) -> Result<bool, sqlx::Error> {
        let recorded = sqlx::query("UPDATE accounts SET terms_version = $2, terms_accepted_at = $3 WHERE id = $1 AND terms_version IS NULL")
            .bind(account.as_bytes().as_slice())
            .bind(version.as_str())
            .bind(now)
            .execute(&self.pool)
            .await?
            .rows_affected();
        Ok(recorded == 1)
    }

    pub async fn terms_acceptance(&self, account: AccountId) -> Result<Option<TermsAcceptance>, sqlx::Error> {
        let row: Option<(Option<String>, Option<i64>)> = sqlx::query_as("SELECT terms_version, terms_accepted_at FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.pool).await?;
        let Some((Some(version), Some(accepted_at))) = row else { return Ok(None) };
        let version = TermsVersion::parse(&version).ok_or_else(|| corrupt("accounts.terms_version"))?;
        Ok(Some(TermsAcceptance { version, accepted_at }))
    }

    pub async fn update_profile(&self, account: AccountId, profile: ProfileUpdate) -> Result<(), sqlx::Error> {
        let (set_nickname, nickname) = profile.nickname.into_sql();
        let (set_email, email) = profile.email.into_sql();
        sqlx::query("UPDATE accounts SET nickname = CASE WHEN $2 THEN $3 ELSE nickname END, email = CASE WHEN $4 THEN $5 ELSE email END WHERE id = $1")
            .bind(account.as_bytes().as_slice())
            .bind(set_nickname)
            .bind(nickname)
            .bind(set_email)
            .bind(email)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn insert_session(&self, session: &str, account: AccountId, now: i64) -> Result<(), sqlx::Error> {
        sqlx::query("INSERT INTO sessions (token_hash, account_id, created_at, last_used_at) VALUES ($1, $2, $3, $3)")
            .bind(sha256(session))
            .bind(account.as_bytes().as_slice())
            .bind(now)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn touch_session(&self, session: &str, now: i64) -> Result<Option<SessionRecord>, sqlx::Error> {
        let hash = sha256(session);
        let row = sqlx::query(
            "SELECT s.account_id, s.created_at, s.last_used_at, s.device_key, a.provider, a.nickname, a.email FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = $1",
        )
        .bind(&hash)
        .fetch_optional(&self.pool)
        .await?;
        let Some(row) = row else { return Ok(None) };
        let created_at: i64 = row.get("created_at");
        let last_used_at: i64 = row.get("last_used_at");
        if session_expired(now, created_at, last_used_at) {
            sqlx::query("DELETE FROM sessions WHERE token_hash = $1").bind(&hash).execute(&self.pool).await?;
            return Ok(None);
        }
        if now - last_used_at > SESSION_TOUCH_SECONDS {
            sqlx::query("UPDATE sessions SET last_used_at = $1 WHERE token_hash = $2 AND last_used_at = $3")
                .bind(now)
                .bind(&hash)
                .bind(last_used_at)
                .execute(&self.pool)
                .await?;
        }
        let Some(account) = account_id(row.get("account_id")) else { return Ok(None) };
        let Some(provider) = LoginProvider::parse(row.get::<&str, _>("provider")) else { return Ok(None) };
        Ok(Some(SessionRecord { account, provider, created_at, device_key: device_key(row.get("device_key")), profile: AccountProfile { nickname: row.get("nickname"), email: row.get("email") } }))
    }

    pub async fn bind_device_key(&self, session: &str, key: DevicePublicKey) -> Result<DeviceBind, sqlx::Error> {
        let hash = sha256(session);
        let bound = sqlx::query("UPDATE sessions SET device_key = $1 WHERE token_hash = $2 AND device_key IS NULL")
            .bind(key.as_bytes().as_slice())
            .bind(&hash)
            .execute(&self.pool)
            .await?
            .rows_affected();
        if bound == 1 {
            return Ok(DeviceBind::Bound);
        }
        let current: Option<Option<Vec<u8>>> = sqlx::query_scalar("SELECT device_key FROM sessions WHERE token_hash = $1").bind(&hash).fetch_optional(&self.pool).await?;
        Ok(match current.map(device_key) {
            None => DeviceBind::NoSession,
            Some(current) if current == Some(key) => DeviceBind::AlreadyBound,
            Some(_) => DeviceBind::OtherKeyBound,
        })
    }

    pub async fn register_device_key(&self, account: AccountId, key: DevicePublicKey, at_ms: i64) -> Result<(), sqlx::Error> {
        sqlx::query("INSERT INTO device_keys (account_id, fingerprint, public_key, registered_at_ms) VALUES ($1, $2, $3, $4) ON CONFLICT (account_id, fingerprint) DO NOTHING")
            .bind(account.as_bytes().as_slice())
            .bind(key.fingerprint().as_bytes().as_slice())
            .bind(key.as_bytes().as_slice())
            .bind(at_ms)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn device_key(&self, account: AccountId, fingerprint: DeviceKeyFingerprint) -> Result<Option<DevicePublicKey>, sqlx::Error> {
        let stored: Option<Vec<u8>> = sqlx::query_scalar("SELECT public_key FROM device_keys WHERE account_id = $1 AND fingerprint = $2")
            .bind(account.as_bytes().as_slice())
            .bind(fingerprint.as_bytes().as_slice())
            .fetch_optional(&self.pool)
            .await?;
        stored.map(|bytes| DevicePublicKey::parse(&bytes).ok_or_else(|| corrupt("device_keys.public_key"))).transpose()
    }

    pub async fn put_lease(&self, account: AccountId, lease: StoredLease) -> Result<(), sqlx::Error> {
        sqlx::query("INSERT INTO accumulate_leases (account_id, device_key, envelope, expires_at_ms, granted_at_ms) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (account_id) DO UPDATE SET device_key = EXCLUDED.device_key, envelope = EXCLUDED.envelope, expires_at_ms = EXCLUDED.expires_at_ms, granted_at_ms = EXCLUDED.granted_at_ms")
            .bind(account.as_bytes().as_slice())
            .bind(lease.device_key.as_bytes().as_slice())
            .bind(&lease.envelope)
            .bind(lease.expires_at_ms)
            .bind(lease.granted_at_ms)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn vault_blob(&self, account: AccountId) -> Result<Option<contract::vault_blob::VaultBlobView>, sqlx::Error> {
        let row = sqlx::query("SELECT blob, updated_at_ms FROM vault_blobs WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.pool).await?;
        row.as_ref().map(vault_blob_view).transpose()
    }

    pub async fn put_vault_blob(&self, account: AccountId, read_version: u64, blob: contract::vault_blob::VaultBlob, at_ms: i64) -> Result<VaultBlobWrite, sqlx::Error> {
        let version = i64::try_from(blob.version).map_err(|error| sqlx::Error::Encode(Box::new(error)))?;
        let read = i64::try_from(read_version).map_err(|error| sqlx::Error::Encode(Box::new(error)))?;
        let body = serde_json::to_value(&blob).map_err(|error| sqlx::Error::Encode(Box::new(error)))?;
        let id = account.as_bytes().as_slice();
        let written = if read == 0 {
            sqlx::query("INSERT INTO vault_blobs (account_id, version, blob, updated_at_ms) SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1) ON CONFLICT (account_id) DO NOTHING")
                .bind(id)
                .bind(version)
                .bind(body)
                .bind(at_ms)
                .execute(&self.pool)
                .await?
        } else {
            sqlx::query("UPDATE vault_blobs SET version = $2, blob = $3, updated_at_ms = $4 WHERE account_id = $1 AND version = $5").bind(id).bind(version).bind(body).bind(at_ms).bind(read).execute(&self.pool).await?
        };
        if written.rows_affected() == 1 {
            return Ok(VaultBlobWrite::Written);
        }
        let mut connection = self.pool.acquire().await?;
        Ok(VaultBlobWrite::Conflict(vault_blob_in(&mut connection, id).await?))
    }

    pub async fn delete_vault_blob(&self, account: AccountId, read_version: u64) -> Result<VaultBlobWrite, sqlx::Error> {
        let read = i64::try_from(read_version).map_err(|error| sqlx::Error::Encode(Box::new(error)))?;
        let id = account.as_bytes().as_slice();
        let mut transaction = self.pool.begin().await?;
        let deleted = sqlx::query("DELETE FROM vault_blobs WHERE account_id = $1 AND version = $2").bind(id).bind(read).execute(&mut *transaction).await?.rows_affected();
        let outcome = if deleted == 1 { VaultBlobWrite::Written } else { VaultBlobWrite::Conflict(vault_blob_in(&mut transaction, id).await?) };
        transaction.commit().await?;
        Ok(outcome)
    }

    pub async fn vault_blob_rows(&self) -> Result<i64, sqlx::Error> {
        Ok(sqlx::query("SELECT count(*) AS rows FROM vault_blobs").fetch_one(&self.pool).await?.get("rows"))
    }

    pub async fn lease(&self, account: AccountId) -> Result<Option<StoredLease>, sqlx::Error> {
        let row = sqlx::query("SELECT device_key, envelope, expires_at_ms, granted_at_ms FROM accumulate_leases WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.pool).await?;
        row.as_ref().map(stored_lease).transpose()
    }

    pub async fn leases(&self) -> Result<Vec<(AccountId, StoredLease)>, sqlx::Error> {
        let rows = sqlx::query("SELECT account_id, device_key, envelope, expires_at_ms, granted_at_ms FROM accumulate_leases").fetch_all(&self.pool).await?;
        rows.iter()
            .map(|row| {
                let account: Vec<u8> = row.get("account_id");
                let account = account.try_into().map_err(|_| corrupt("accumulate_leases.account_id"))?;
                Ok((AccountId::from_bytes(account), stored_lease(row)?))
            })
            .collect()
    }

    pub async fn delete_lease(&self, account: AccountId) -> Result<bool, sqlx::Error> {
        Ok(sqlx::query("DELETE FROM accumulate_leases WHERE account_id = $1").bind(account.as_bytes().as_slice()).execute(&self.pool).await?.rows_affected() == 1)
    }

    pub async fn record_accumulate_run(&self, account: AccountId, record: AccumulateRunRecord) -> Result<bool, sqlx::Error> {
        let reply = serde_json::to_value(&record.reply).map_err(|error| sqlx::Error::Encode(Box::new(error)))?;
        let inserted = sqlx::query("INSERT INTO accumulate_runs (account_id, rule_id, run_date, at_ms, reply) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING")
            .bind(account.as_bytes().as_slice())
            .bind(record.rule_id.as_str())
            .bind(&record.run_date)
            .bind(record.at_ms)
            .bind(reply)
            .execute(&self.pool)
            .await?
            .rows_affected();
        Ok(inserted == 1)
    }

    pub async fn accumulate_claim(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<Option<AccumulateClaim>, sqlx::Error> {
        let row = sqlx::query("SELECT plan, origin FROM accumulate_claims WHERE account_id = $1 AND rule_id = $2 AND run_date = $3")
            .bind(account.as_bytes().as_slice())
            .bind(rule_id)
            .bind(run_date)
            .fetch_optional(&self.pool)
            .await?;
        row.map(|row| {
            let plan_value: serde_json::Value = row.get("plan");
            let plan = serde_json::from_value(plan_value).map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
            let origin_raw: String = row.get("origin");
            let origin = ClaimOrigin::parse(&origin_raw).ok_or_else(|| sqlx::Error::Decode(Box::new(std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid claim origin"))))?;
            Ok(AccumulateClaim { plan, origin })
        })
        .transpose()
    }

    pub async fn claim_accumulate_run(&self, account: AccountId, rule_id: &str, run_date: &str, claim: AccumulateClaim, stale: Option<contract::accumulate::AccumulatePlan>, at_ms: i64) -> Result<ClaimOutcome, sqlx::Error> {
        let encode = |plan| serde_json::to_value(plan).map_err(|error| sqlx::Error::Encode(Box::new(error)));
        let body = encode(claim.plan)?;
        match claim.origin {
            ClaimOrigin::App => {
                let inserted = sqlx::query("INSERT INTO accumulate_claims (account_id, rule_id, run_date, plan, origin, claimed_at_ms) VALUES ($1, $2, $3, $4, 'app', $5) ON CONFLICT (account_id, rule_id, run_date) DO NOTHING")
                    .bind(account.as_bytes().as_slice())
                    .bind(rule_id)
                    .bind(run_date)
                    .bind(body)
                    .bind(at_ms)
                    .execute(&self.pool)
                    .await?
                    .rows_affected();
                if inserted == 1 {
                    return Ok(ClaimOutcome::Claimed(claim.plan));
                }
                let existing = self.accumulate_claim(account, rule_id, run_date).await?.ok_or(sqlx::Error::RowNotFound)?;
                Ok(ClaimOutcome::OwnedByOther(existing))
            }
            ClaimOrigin::Server => {
                let stale = stale.map(encode).transpose()?;
                sqlx::query("INSERT INTO accumulate_claims (account_id, rule_id, run_date, plan, origin, claimed_at_ms) VALUES ($1, $2, $3, $4, 'server', $5) ON CONFLICT (account_id, rule_id, run_date) DO UPDATE SET plan = EXCLUDED.plan, claimed_at_ms = EXCLUDED.claimed_at_ms WHERE accumulate_claims.origin = 'server' AND accumulate_claims.plan = $6")
                    .bind(account.as_bytes().as_slice())
                    .bind(rule_id)
                    .bind(run_date)
                    .bind(body)
                    .bind(at_ms)
                    .bind(stale)
                    .execute(&self.pool)
                    .await?;
                let existing = self.accumulate_claim(account, rule_id, run_date).await?.ok_or(sqlx::Error::RowNotFound)?;
                if existing.origin == ClaimOrigin::Server {
                    Ok(ClaimOutcome::Claimed(existing.plan))
                } else {
                    Ok(ClaimOutcome::OwnedByOther(existing))
                }
            }
        }
    }

    pub async fn release_app_accumulate_claim(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<bool, sqlx::Error> {
        let deleted = sqlx::query("DELETE FROM accumulate_claims WHERE account_id = $1 AND rule_id = $2 AND run_date = $3 AND origin = 'app' AND NOT EXISTS (SELECT 1 FROM accumulate_runs WHERE account_id = $1 AND rule_id = $2 AND run_date = $3)")
            .bind(account.as_bytes().as_slice())
            .bind(rule_id)
            .bind(run_date)
            .execute(&self.pool)
            .await?
            .rows_affected();
        Ok(deleted == 1)
    }

    pub async fn accumulate_run_recorded(&self, account: AccountId, rule_id: &str, run_date: &str) -> Result<bool, sqlx::Error> {
        let found: Option<i64> = sqlx::query_scalar("SELECT at_ms FROM accumulate_runs WHERE account_id = $1 AND rule_id = $2 AND run_date = $3").bind(account.as_bytes().as_slice()).bind(rule_id).bind(run_date).fetch_optional(&self.pool).await?;
        Ok(found.is_some())
    }

    pub async fn accumulate_runs(&self, account: AccountId, limit: usize) -> Result<Vec<AccumulateRunRecord>, sqlx::Error> {
        let rows = sqlx::query("SELECT rule_id, run_date, at_ms, reply FROM accumulate_runs WHERE account_id = $1 ORDER BY at_ms DESC, rule_id DESC LIMIT $2")
            .bind(account.as_bytes().as_slice())
            .bind(i64::try_from(limit).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| {
                let rule_id: String = row.get("rule_id");
                let reply: serde_json::Value = row.get("reply");
                Ok(AccumulateRunRecord {
                    rule_id: contract::accumulate::AccumulateRuleId::parse(&rule_id).map_err(|_| corrupt("accumulate_runs.rule_id"))?,
                    run_date: row.get("run_date"),
                    at_ms: row.get("at_ms"),
                    reply: serde_json::from_value(reply).map_err(|error| sqlx::Error::Decode(Box::new(error)))?,
                })
            })
            .collect()
    }

    pub async fn documents_of_kind(&self, kind: DocumentKind) -> Result<Vec<(AccountId, StoredDocument)>, sqlx::Error> {
        let query = format!("SELECT account_id, {DOCUMENT_COLUMNS} FROM documents WHERE kind = $1 AND NOT deleted ORDER BY account_id, id");
        let rows = sqlx::query(sqlx::AssertSqlSafe(query)).bind(kind.wire_name()).fetch_all(&self.pool).await?;
        Ok(rows
            .iter()
            .filter_map(|row| {
                let owner: Vec<u8> = row.get("account_id");
                let id: String = row.get("id");
                let document = owner.try_into().ok().map(AccountId::from_bytes).zip(loaded(row));
                if document.is_none() {
                    tracing::error!(kind = kind.wire_name(), id, "읽지 못하는 문서 행이라 예약 실행에서 뺐다");
                }
                document.map(|(owner, row)| (owner, row.stored()))
            })
            .collect())
    }

    pub async fn advance_mark(&self, session: &str, mark: SignatureMark, signed_at_ms: i64) -> Result<bool, sqlx::Error> {
        let statement = match mark {
            SignatureMark::Ticket => "UPDATE sessions SET last_ticket_signed_at_ms = $1 WHERE token_hash = $2 AND last_ticket_signed_at_ms < $1",
            SignatureMark::Vault => "UPDATE sessions SET last_vault_signed_at_ms = $1 WHERE token_hash = $2 AND last_vault_signed_at_ms < $1",
        };
        let advanced = sqlx::query(statement)
            .bind(signed_at_ms)
            .bind(sha256(session))
            .execute(&self.pool)
            .await?
            .rows_affected();
        Ok(advanced == 1)
    }

    pub async fn revoke_session(&self, session: &str) -> Result<(), sqlx::Error> {
        sqlx::query("DELETE FROM sessions WHERE token_hash = $1").bind(sha256(session)).execute(&self.pool).await?;
        Ok(())
    }

    pub async fn delete_account(&self, account: AccountId) -> Result<(), sqlx::Error> {
        sqlx::query("DELETE FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).execute(&self.pool).await?;
        Ok(())
    }

    pub async fn assigned_cell(&self, account: AccountId) -> Result<Option<CellId>, sqlx::Error> {
        let cell: Option<i32> = sqlx::query_scalar("SELECT cell FROM account_cells WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.pool).await?;
        cell.map(|cell| u16::try_from(cell).map(CellId).map_err(|error| sqlx::Error::Decode(Box::new(error)))).transpose()
    }

    pub async fn assign_cell(&self, account: AccountId, plan: CellPlan) -> Result<CellSlot, sqlx::Error> {
        let id = account.as_bytes().as_slice();
        let find = "SELECT cell FROM account_cells WHERE account_id = $1";
        let existing: Option<i32> = sqlx::query_scalar(find).bind(id).fetch_optional(&self.pool).await?;
        if let Some(cell) = existing.and_then(|cell| u16::try_from(cell).ok()).filter(|cell| *cell < plan.cells()) {
            return Ok(CellSlot::Assigned(CellId(cell)));
        }
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(CELL_ASSIGNMENT_LOCK).execute(&mut *transaction).await?;
        let existing: Option<i32> = sqlx::query_scalar(find).bind(id).fetch_optional(&mut *transaction).await?;
        if let Some(cell) = existing.and_then(|cell| u16::try_from(cell).ok()).filter(|cell| *cell < plan.cells()) {
            return Ok(CellSlot::Assigned(CellId(cell)));
        }
        let rows = sqlx::query("SELECT cell, COUNT(*) AS assigned FROM account_cells WHERE account_id <> $1 GROUP BY cell").bind(id).fetch_all(&mut *transaction).await?;
        let load: HashMap<i32, i64> = rows.iter().map(|row| (row.get("cell"), row.get("assigned"))).collect();
        let Some(cell) = least_loaded_cell(plan, |cell| load.get(&i32::from(cell.0)).map_or(0, |count| u32::try_from(*count).unwrap_or(u32::MAX))) else {
            return Ok(CellSlot::Full);
        };
        sqlx::query("INSERT INTO account_cells (account_id, cell) VALUES ($1, $2) ON CONFLICT (account_id) DO UPDATE SET cell = EXCLUDED.cell")
            .bind(id)
            .bind(i32::from(cell.0))
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(CellSlot::Assigned(cell))
    }

    pub async fn document(&self, account: AccountId, kind: DocumentKind, id: &str) -> Result<Option<StoredDocument>, sqlx::Error> {
        let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND kind = $2 AND id = $3");
        let row = sqlx::query(sqlx::AssertSqlSafe(query)).bind(account.as_bytes().as_slice()).bind(kind.wire_name()).bind(id).fetch_optional(&self.pool).await?;
        Ok(row.as_ref().and_then(loaded).map(|document| document.stored()))
    }

    pub async fn documents(&self, account: AccountId, kind: DocumentKind) -> Result<Vec<StoredDocument>, sqlx::Error> {
        let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND kind = $2 AND NOT deleted ORDER BY id");
        let rows = sqlx::query(sqlx::AssertSqlSafe(query)).bind(account.as_bytes().as_slice()).bind(kind.wire_name()).fetch_all(&self.pool).await?;
        Ok(rows.iter().filter_map(loaded).map(|document| document.stored()).collect())
    }

    pub async fn mutate_document(&self, account: AccountId, kind: DocumentKind, id: &str, mutation: Mutation, now_ms: i64) -> Result<DocumentOutcome, sqlx::Error> {
        let owner = account.as_bytes().as_slice();
        let mut transaction = self.pool.begin().await?;
        let counters = sqlx::query("SELECT document_seq, document_bytes, document_count, purged_through_seq FROM accounts WHERE id = $1 FOR UPDATE").bind(owner).fetch_optional(&mut *transaction).await?;
        let Some(counters) = counters else { return Ok(DocumentOutcome::NotFound) };
        let (document_seq, document_bytes, document_count, known_purged_through): (i64, i64, i64, i64) = (counters.get("document_seq"), counters.get("document_bytes"), counters.get("document_count"), counters.get("purged_through_seq"));
        let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND kind = $2 AND id = $3");
        let current = sqlx::query(sqlx::AssertSqlSafe(query)).bind(owner).bind(kind.wire_name()).bind(id).fetch_optional(&mut *transaction).await?;
        let current = current.as_ref().and_then(loaded);
        let row = match decide(kind, current.as_ref().map(|document| &document.row), mutation) {
            Decision::Write(row) => row,
            Decision::Conflict if current.is_none() => return Ok(DocumentOutcome::Gone),
            Decision::Conflict => return Ok(DocumentOutcome::Conflict(current.map(|document| document.stored()))),
            Decision::NotFound => return Ok(DocumentOutcome::NotFound),
            Decision::Invalid(reason) => return Ok(DocumentOutcome::Invalid(reason)),
        };
        let becomes_live = !row.deleted && current.as_ref().is_none_or(|document| document.row.deleted);
        if let Some(cap) = kind.max_live_documents().filter(|_| becomes_live) {
            let live: i64 = sqlx::query_scalar("SELECT count(*) FROM documents WHERE account_id = $1 AND kind = $2 AND NOT deleted").bind(owner).bind(kind.wire_name()).fetch_one(&mut *transaction).await?;
            if usize::try_from(live).unwrap_or(usize::MAX) >= cap {
                return Ok(DocumentOutcome::Invalid(KIND_FULL));
            }
        }
        let old_size = current.as_ref().map_or(0, |document| document.row.size);
        let mut bytes = usize::try_from(document_bytes).unwrap_or(usize::MAX).saturating_sub(old_size).saturating_add(row.size);
        let mut purged_through = 0_i64;
        let mut count = usize::try_from(document_count).unwrap_or(usize::MAX).saturating_add(usize::from(current.is_none()));
        if count > MAX_ACCOUNT_DOCUMENTS && current.is_none() {
            let excess = i64::try_from(count - MAX_ACCOUNT_DOCUMENTS).unwrap_or(i64::MAX);
            let purged: Vec<(i64, i64)> = sqlx::query_as(
                "DELETE FROM documents WHERE (account_id, kind, id) IN (SELECT account_id, kind, id FROM documents WHERE account_id = $1 AND deleted ORDER BY seq LIMIT $2) RETURNING size, seq",
            )
            .bind(owner)
            .bind(excess)
            .fetch_all(&mut *transaction)
            .await?;
            count -= purged.len();
            bytes = bytes.saturating_sub(purged.iter().map(|(size, _)| usize::try_from(*size).unwrap_or(0)).sum());
            purged_through = purged.iter().map(|(_, seq)| *seq).max().unwrap_or(0);
        }
        if bytes > ACCOUNT_DOCUMENT_BYTES || count > MAX_ACCOUNT_DOCUMENTS {
            return Ok(DocumentOutcome::AccountFull);
        }
        let seq = document_seq + 1;
        let row = if current.is_none() { recreated_above(row, known_purged_through.max(purged_through)) } else { row };
        let body = row.body.as_ref().map(serde_json::Value::to_string);
        sqlx::query(
            "INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (account_id, kind, id) DO UPDATE SET version = EXCLUDED.version, deleted = EXCLUDED.deleted, body = EXCLUDED.body, size = EXCLUDED.size, seq = EXCLUDED.seq, updated_at_ms = EXCLUDED.updated_at_ms",
        )
        .bind(owner)
        .bind(kind.wire_name())
        .bind(id)
        .bind(row.version)
        .bind(row.deleted)
        .bind(body)
        .bind(i64::try_from(row.size).unwrap_or(i64::MAX))
        .bind(seq)
        .bind(now_ms)
        .execute(&mut *transaction)
        .await?;
        sqlx::query("UPDATE accounts SET document_seq = $1, document_bytes = $2, document_count = $3, purged_through_seq = GREATEST(purged_through_seq, $4) WHERE id = $5")
            .bind(seq)
            .bind(i64::try_from(bytes).unwrap_or(i64::MAX))
            .bind(i64::try_from(count).unwrap_or(i64::MAX))
            .bind(purged_through)
            .bind(owner)
            .execute(&mut *transaction)
            .await?;
        let change = DocumentChange { seq, kind, id: id.to_owned(), version: row.version, deleted: row.deleted };
        let notice = serde_json::to_string(&ChangeNotice { account, change }).unwrap_or_default();
        sqlx::query("SELECT pg_notify($1, $2)").bind(CHANGE_CHANNEL).bind(notice).execute(&mut *transaction).await?;
        transaction.commit().await?;
        Ok(DocumentOutcome::Written(stored(kind, id, &row, now_ms)))
    }

    pub async fn changes(&self, account: AccountId, after: i64, limit: usize) -> Result<DocumentChanges, sqlx::Error> {
        let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND seq > $2 ORDER BY seq LIMIT $3");
        let rows = sqlx::query(sqlx::AssertSqlSafe(query))
            .bind(account.as_bytes().as_slice())
            .bind(after)
            .bind(i64::try_from(limit + 1).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?;
        let counters = sqlx::query("SELECT document_seq, purged_through_seq FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.pool).await?;
        let (head, purged_through): (i64, i64) = counters.map_or((0, 0), |row| (row.get("document_seq"), row.get("purged_through_seq")));
        if after < purged_through {
            return Ok(resync_page(head));
        }
        Ok(page(rows.iter().filter_map(loaded).map(|document| document.change()).collect(), after, limit, head))
    }

    pub fn subscribe_changes(&self) -> broadcast::Receiver<ChangeSignal> {
        self.changes.subscribe()
    }

    pub async fn append_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        append_audit_in(&mut transaction, account, at_ms, device_key, event).await?;
        transaction.commit().await
    }

    pub async fn heatmap_catalog(&self) -> Result<HeatmapCatalog, sqlx::Error> {
        let row = sqlx::query("SELECT version, body, updated_at_ms FROM heatmap_catalog WHERE singleton = TRUE").fetch_optional(&self.pool).await?;
        match row {
            Some(row) => catalog_from_row(&row),
            None => Ok(HeatmapCatalog::empty()),
        }
    }

    pub async fn publish_heatmap_catalog(&self, base_version: i64, themes: Vec<CatalogTheme>, note: Option<String>, publisher: CatalogPublisher, at_ms: i64) -> Result<CatalogPublishOutcome, sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(HEATMAP_CATALOG_LOCK).execute(&mut *transaction).await?;
        let current = match sqlx::query("SELECT version, body, updated_at_ms FROM heatmap_catalog WHERE singleton = TRUE FOR UPDATE").fetch_optional(&mut *transaction).await? {
            Some(row) => catalog_from_row(&row)?,
            None => HeatmapCatalog::empty(),
        };
        if current.version != base_version {
            return Ok(CatalogPublishOutcome::Conflict(current));
        }
        let next_version = current.version + 1;
        let diff = catalog_diff_counts(&current.themes, &themes);
        let body = serde_json::to_string(&themes).map_err(|error| sqlx::Error::Encode(Box::new(error)))?;
        let size = i64::try_from(body.len()).map_err(|error| sqlx::Error::Encode(Box::new(error)))?;
        let actor_account = publisher.account();
        let actor = actor_account.as_ref().map(|account| account.as_bytes().as_slice());
        sqlx::query(
            "INSERT INTO heatmap_catalog (singleton, version, body, size, updated_at_ms, updated_by) VALUES (TRUE, $1, $2, $3, $4, $5) ON CONFLICT (singleton) DO UPDATE SET version = EXCLUDED.version, body = EXCLUDED.body, size = EXCLUDED.size, updated_at_ms = EXCLUDED.updated_at_ms, updated_by = EXCLUDED.updated_by",
        )
        .bind(next_version)
        .bind(&body)
        .bind(size)
        .bind(at_ms)
        .bind(actor)
        .execute(&mut *transaction)
        .await?;
        sqlx::query(
            "INSERT INTO heatmap_catalog_versions (version, body, published_at_ms, published_by, via, note, added, removed, changed) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(next_version)
        .bind(&body)
        .bind(at_ms)
        .bind(actor)
        .bind(publisher.via().as_str())
        .bind(note.as_deref())
        .bind(i32::from(diff.added))
        .bind(i32::from(diff.removed))
        .bind(i32::from(diff.changed))
        .execute(&mut *transaction)
        .await?;
        if let CatalogPublisher::Session { account, device_key } = publisher {
            append_audit_in(&mut transaction, account, at_ms, device_key, catalog_audit_event(next_version, &themes, diff)).await?;
        }
        transaction.commit().await?;
        Ok(CatalogPublishOutcome::Published(HeatmapCatalog { version: next_version, updated_at_ms: at_ms, themes }))
    }

    pub async fn heatmap_catalog_versions(&self) -> Result<Vec<CatalogVersionRecord>, sqlx::Error> {
        let rows = sqlx::query("SELECT version, body, published_at_ms, published_by, via, note, added, removed, changed FROM heatmap_catalog_versions ORDER BY version ASC")
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| {
                let body: String = row.get("body");
                let themes: Vec<CatalogTheme> = serde_json::from_str(&body).map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
                let published_by = row
                    .get::<Option<Vec<u8>>, _>("published_by")
                    .map(|bytes| account_id(bytes).ok_or_else(|| corrupt("heatmap_catalog_versions.published_by")))
                    .transpose()?;
                let via = CatalogPublishVia::parse(row.get::<&str, _>("via")).ok_or_else(|| corrupt("heatmap_catalog_versions.via"))?;
                Ok(CatalogVersionRecord {
                    version: row.get("version"),
                    themes,
                    published_at_ms: row.get("published_at_ms"),
                    published_by,
                    via,
                    note: row.get("note"),
                    added: row.get("added"),
                    removed: row.get("removed"),
                    changed: row.get("changed"),
                })
            })
            .collect()
    }

    pub async fn audit_page(&self, account: AccountId, after: i64, limit: usize) -> Result<AuditPage, sqlx::Error> {
        let rows = sqlx::query("SELECT seq, prev_hash, hash, entry FROM audit_log WHERE account_id = $1 AND seq > $2 ORDER BY seq LIMIT $3")
            .bind(account.as_bytes().as_slice())
            .bind(after)
            .bind(i64::try_from(limit + 1).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?;
        let hash = |bytes: Vec<u8>| bytes.try_into().map(AuditHash::from_bytes).map_err(|_| sqlx::Error::Protocol("감사 해시 길이가 32바이트가 아니다".into()));
        let records = rows
            .into_iter()
            .map(|row| Ok(AuditRecord { seq: row.get("seq"), prev_hash: hash(row.get("prev_hash"))?, hash: hash(row.get("hash"))?, entry: row.get("entry") }))
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
        let head = sqlx::query("SELECT audit_seq, audit_head FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&self.pool).await?;
        let (head_seq, head_hash) = match head {
            Some(row) => (row.get("audit_seq"), hash(row.get("audit_head"))?),
            None => (0, AuditHash::GENESIS),
        };
        Ok(audit_page_of(records, after, limit, head_seq, head_hash))
    }

    pub async fn claim_refusal_audit(&self, session: &str, now_ms: i64, window_ms: i64) -> Result<bool, sqlx::Error> {
        let claimed = sqlx::query("UPDATE sessions SET last_refusal_audit_ms = $1 WHERE token_hash = $2 AND last_refusal_audit_ms <= $3")
            .bind(now_ms)
            .bind(sha256(session))
            .bind(now_ms.saturating_sub(window_ms))
            .execute(&self.pool)
            .await?
            .rows_affected();
        Ok(claimed == 1)
    }
}

fn corrupt(column: &'static str) -> sqlx::Error {
    sqlx::Error::Decode(format!("{column} 값을 읽지 못했다").into())
}

fn stored_lease(row: &PgRow) -> Result<StoredLease, sqlx::Error> {
    let device_key: Vec<u8> = row.get("device_key");
    let device_key = device_key.try_into().map_err(|_| corrupt("accumulate_leases.device_key"))?;
    Ok(StoredLease { device_key: DeviceKeyFingerprint::from_bytes(device_key), envelope: row.get("envelope"), expires_at_ms: row.get("expires_at_ms"), granted_at_ms: row.get("granted_at_ms") })
}

fn vault_blob_view(row: &PgRow) -> Result<contract::vault_blob::VaultBlobView, sqlx::Error> {
    let blob: serde_json::Value = row.get("blob");
    let blob = serde_json::from_value(blob).map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
    Ok(contract::vault_blob::VaultBlobView { blob, updated_at_ms: row.get("updated_at_ms") })
}

async fn vault_blob_in(connection: &mut sqlx::PgConnection, account: &[u8]) -> Result<Option<contract::vault_blob::VaultBlobView>, sqlx::Error> {
    let row = sqlx::query("SELECT blob, updated_at_ms FROM vault_blobs WHERE account_id = $1").bind(account).fetch_optional(connection).await?;
    row.as_ref().map(vault_blob_view).transpose()
}

fn catalog_from_row(row: &PgRow) -> Result<HeatmapCatalog, sqlx::Error> {
    let body: String = row.get("body");
    let themes: Vec<CatalogTheme> = serde_json::from_str(&body).map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
    Ok(HeatmapCatalog { version: row.get("version"), updated_at_ms: row.get("updated_at_ms"), themes })
}

pub(super) async fn append_audit_in(connection: &mut sqlx::PgConnection, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let head = sqlx::query("SELECT audit_seq, audit_head FROM accounts WHERE id = $1 FOR UPDATE").bind(owner).fetch_optional(&mut *connection).await?;
    let Some(head) = head else { return Ok(()) };
    let prev = head.get::<Vec<u8>, _>("audit_head").try_into().map(AuditHash::from_bytes).map_err(|_| sqlx::Error::Protocol("감사 사슬 머리 길이가 32바이트가 아니다".into()))?;
    let seq = head.get::<i64, _>("audit_seq") + 1;
    let record = AuditRecord::seal(prev, &AuditEntry { seq, at_ms, device_key, event });
    sqlx::query("INSERT INTO audit_log (account_id, seq, prev_hash, hash, entry) VALUES ($1, $2, $3, $4, $5)")
        .bind(owner)
        .bind(seq)
        .bind(record.prev_hash.as_bytes().as_slice())
        .bind(record.hash.as_bytes().as_slice())
        .bind(&record.entry)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE accounts SET audit_seq = $1, audit_head = $2 WHERE id = $3").bind(seq).bind(record.hash.as_bytes().as_slice()).bind(owner).execute(&mut *connection).await?;
    Ok(())
}
