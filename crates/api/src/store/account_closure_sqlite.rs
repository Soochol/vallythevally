use super::session_cache::Forget;
use super::sqlite::{SqliteStore, account_id, corrupt};
use super::sqlite_writer::Verdict;
use crate::community::policy::WITHDRAWN_AUTHOR_NAME;
use contract::ticket::AccountId;
use sqlx::SqliteConnection;

const AUDIT_ROWS_PER_STEP: i64 = 2_000;
const DOCUMENTS_PER_STEP: i64 = 500;

const WITHDRAW_ACCESS: [&str; 8] = [
    "DELETE FROM identities WHERE account_id = $1",
    "DELETE FROM sessions WHERE account_id = $1",
    "DELETE FROM device_keys WHERE account_id = $1",
    "DELETE FROM key_owners WHERE account_id = $1",
    "DELETE FROM vault_blobs WHERE account_id = $1",
    "DELETE FROM account_cells WHERE account_id = $1",
    "DELETE FROM order_intents WHERE account_id = $1",
    "DELETE FROM account_attendance_days WHERE account_id = $1",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Closure {
    Pending,
    Done,
}

async fn anonymize_community_in(connection: &mut SqliteConnection, account: AccountId) -> Result<(), sqlx::Error> {
    let key = account.to_base64url();
    sqlx::query("UPDATE community_posts SET author_account = NULL, author_name_snapshot = $2 WHERE author_account = $1")
        .bind(&key)
        .bind(WITHDRAWN_AUTHOR_NAME)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE community_comments SET author_account = NULL, author_name_snapshot = $2 WHERE author_account = $1")
        .bind(&key)
        .bind(WITHDRAWN_AUTHOR_NAME)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE community_chat_messages SET account_id = NULL, author_name_snapshot = $2 WHERE account_id = $1")
        .bind(&key)
        .bind(WITHDRAWN_AUTHOR_NAME)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE community_reports SET target_author_account = NULL, target_author_name = $2 WHERE target_author_account = $1")
        .bind(&key)
        .bind(WITHDRAWN_AUTHOR_NAME)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE community_chat_mentions SET account_id = NULL WHERE account_id = $1")
        .bind(&key)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE community_images SET owner_account = NULL WHERE owner_account = $1")
        .bind(&key)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE community_posts SET vote_count = MAX(0, vote_count - 1) WHERE id IN (SELECT post_id FROM community_votes WHERE account_id = $1)")
        .bind(&key)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE community_chat_messages SET vote_count = MAX(0, vote_count - 1) WHERE id IN (SELECT chat_id FROM community_chat_votes WHERE account_id = $1)")
        .bind(&key)
        .execute(&mut *connection)
        .await?;
    sqlx::query("DELETE FROM community_mutes WHERE account_id = $1 OR muted_account_id = $1")
        .bind(&key)
        .execute(&mut *connection)
        .await?;
    sqlx::query("DELETE FROM community_live_events WHERE target_account = $1 OR instr(payload, $1) > 0")
        .bind(&key)
        .execute(&mut *connection)
        .await?;
    for statement in [
        "DELETE FROM community_broadcast_dismissals WHERE account_id = $1",
        "DELETE FROM community_broadcast_reads WHERE account_id = $1",
        "DELETE FROM community_inbox_items WHERE account_id = $1",
        "DELETE FROM release_note_marks WHERE account_id = $1",
        "DELETE FROM community_votes WHERE account_id = $1",
        "DELETE FROM community_chat_votes WHERE account_id = $1",
        "DELETE FROM community_chat_calls WHERE account_id = $1",
        "DELETE FROM community_sanctions WHERE account_id = $1",
        "DELETE FROM community_chat_pauses WHERE account_id = $1",
        "DELETE FROM user_requests WHERE author_account = $1",
        "DELETE FROM user_request_images WHERE owner_account = $1",
        "DELETE FROM user_request_submissions WHERE account_id = $1",
    ] {
        sqlx::query(statement).bind(&key).execute(&mut *connection).await?;
    }
    sqlx::query("UPDATE user_request_messages SET author_account = NULL WHERE author_account = $1")
        .bind(&key)
        .execute(&mut *connection)
        .await?;
    Ok(())
}

async fn remove_account(connection: &mut SqliteConnection, owner: &[u8]) -> Result<Closure, sqlx::Error> {
    sqlx::query("DELETE FROM accounts WHERE id = $1").bind(owner).execute(connection).await?;
    Ok(Closure::Done)
}

async fn begin_in(connection: &mut SqliteConnection, account: AccountId) -> Result<Verdict<Closure>, sqlx::Error> {
    anonymize_community_in(connection, account).await?;
    let owner = account.as_bytes().as_slice();
    let large: bool = sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM (SELECT 1 FROM audit_log WHERE account_id = $1 LIMIT $2)) = $2 OR (SELECT COUNT(*) FROM (SELECT 1 FROM documents WHERE account_id = $1 LIMIT $3)) = $3")
        .bind(owner)
        .bind(AUDIT_ROWS_PER_STEP)
        .bind(DOCUMENTS_PER_STEP)
        .fetch_one(&mut *connection)
        .await?;
    if !large {
        return Ok(Verdict::CommitAndForget(remove_account(connection, owner).await?, Forget::Account(account)));
    }
    sqlx::query("INSERT INTO account_closures (account_id) VALUES ($1) ON CONFLICT DO NOTHING").bind(owner).execute(&mut *connection).await?;
    for statement in WITHDRAW_ACCESS {
        sqlx::query(statement).bind(owner).execute(&mut *connection).await?;
    }
    Ok(Verdict::CommitAndForget(Closure::Pending, Forget::Account(account)))
}

async fn step_in(connection: &mut SqliteConnection, account: AccountId) -> Result<Verdict<Closure>, sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let audit = sqlx::query("DELETE FROM audit_log WHERE account_id = $1 AND seq IN (SELECT seq FROM audit_log WHERE account_id = $1 ORDER BY seq LIMIT $2)").bind(owner).bind(AUDIT_ROWS_PER_STEP).execute(&mut *connection).await?;
    if audit.rows_affected() >= AUDIT_ROWS_PER_STEP.unsigned_abs() {
        return Ok(Verdict::Commit(Closure::Pending));
    }
    let documents = sqlx::query("DELETE FROM documents WHERE rowid IN (SELECT rowid FROM documents WHERE account_id = $1 LIMIT $2)").bind(owner).bind(DOCUMENTS_PER_STEP).execute(&mut *connection).await?;
    if documents.rows_affected() >= DOCUMENTS_PER_STEP.unsigned_abs() {
        return Ok(Verdict::Commit(Closure::Pending));
    }
    Ok(Verdict::Commit(remove_account(connection, owner).await?))
}

impl SqliteStore {
    pub async fn delete_account(&self, account: AccountId) -> Result<(), sqlx::Error> {
        match self.alone(move |connection| Box::pin(begin_in(connection, account))).await? {
            Closure::Done => Ok(()),
            Closure::Pending => self.finish_closure(account).await,
        }
    }

    async fn finish_closure(&self, account: AccountId) -> Result<(), sqlx::Error> {
        while self.alone(move |connection| Box::pin(step_in(connection, account))).await? == Closure::Pending {}
        Ok(())
    }

    pub(super) async fn finish_closures(&self) -> Result<(), sqlx::Error> {
        let owners: Vec<Vec<u8>> = sqlx::query_scalar("SELECT account_id FROM account_closures").fetch_all(&self.readers).await?;
        for owner in owners {
            self.finish_closure(account_id(owner).ok_or_else(|| corrupt("account_closures.account_id"))?).await?;
        }
        Ok(())
    }
}
