use super::{AccountSlot, CellSlot, DeviceBind, NewPendingLogin, PENDING_LOGIN_SECONDS, PendingLogin, PendingLoginSlot, SESSION_IDLE_SECONDS, SESSION_ABSOLUTE_SECONDS, SESSION_TOUCH_SECONDS, SessionRecord, least_loaded_cell, session_expired};
use crate::config::CellPlan;
use crate::secrets::{Secret, random_bytes, sha256};
use contract::device::DevicePublicKey;
use contract::session::LoginProvider;
use contract::ticket::{AccountId, CellId};
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use std::collections::HashMap;

const ACCOUNT_CREATION_LOCK: i64 = 0x7469_6b6b_0001;
const CELL_ASSIGNMENT_LOCK: i64 = 0x7469_6b6b_0002;
const PENDING_LOGIN_LOCK: i64 = 0x7469_6b6b_0003;

#[derive(Clone)]
pub struct PgStore {
    pool: PgPool,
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
        Ok(PgStore { pool })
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
        sqlx::query("INSERT INTO accounts (id, provider, created_at) VALUES ($1, $2, $3)")
            .bind(account.as_bytes().as_slice())
            .bind(provider.as_str())
            .bind(now)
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
            "SELECT s.account_id, s.created_at, s.last_used_at, s.device_key, a.provider FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = $1",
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
        Ok(Some(SessionRecord { account, provider, created_at, device_key: device_key(row.get("device_key")) }))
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

    pub async fn advance_ticket_mark(&self, session: &str, signed_at_ms: i64) -> Result<bool, sqlx::Error> {
        let advanced = sqlx::query("UPDATE sessions SET last_ticket_signed_at_ms = $1 WHERE token_hash = $2 AND last_ticket_signed_at_ms < $1")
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
}
