use super::sqlite::{SqliteStore, encode_error};
use super::sqlite_writer::Verdict;
use super::{AccountChange, DocumentOutcome, KIND_FULL, page, resync_page, stored};
use crate::documents::{Decision, DocumentMeta, DocumentRow, Mutation, decide, needs_current_body, recreated_above};
use contract::documents::{ACCOUNT_DOCUMENT_BYTES, DocumentChange, DocumentChanges, DocumentKind, MAX_ACCOUNT_DOCUMENTS, StoredDocument};
use contract::ticket::AccountId;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqliteConnection};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

const DOCUMENT_COLUMNS: &str = "kind, id, version, deleted, body, size, seq, updated_at_ms";
const DOCUMENT_META_COLUMNS: &str = "version, deleted, size";
const CHANGE_COLUMNS: &str = "seq, kind, id, version, deleted";

struct LoadedDocument {
    kind: DocumentKind,
    id: String,
    row: DocumentRow,
    updated_at_ms: i64,
}

fn loaded(row: &SqliteRow, body_reads: &AtomicU64) -> Option<LoadedDocument> {
    let body = match row.get::<Option<String>, _>("body") {
        Some(text) => {
            body_reads.fetch_add(1, Ordering::Relaxed);
            Some(serde_json::from_str(&text).ok()?)
        }
        None => None,
    };
    Some(LoadedDocument {
        kind: DocumentKind::parse(row.get::<&str, _>("kind"))?,
        id: row.get("id"),
        row: DocumentRow { version: row.get("version"), deleted: row.get("deleted"), body, size: usize::try_from(row.get::<i64, _>("size")).ok()? },
        updated_at_ms: row.get("updated_at_ms"),
    })
}

fn loaded_meta(row: &SqliteRow) -> Option<DocumentMeta> {
    Some(DocumentMeta { version: row.get("version"), deleted: row.get("deleted"), size: usize::try_from(row.get::<i64, _>("size")).ok()? })
}

fn loaded_change(row: &SqliteRow) -> Option<DocumentChange> {
    Some(DocumentChange { seq: row.get("seq"), kind: DocumentKind::parse(row.get::<&str, _>("kind"))?, id: row.get("id"), version: row.get("version"), deleted: row.get("deleted") })
}

impl LoadedDocument {
    fn stored(&self) -> StoredDocument {
        stored(self.kind, &self.id, &self.row, self.updated_at_ms)
    }
}

async fn document_in(executor: impl sqlx::SqliteExecutor<'_>, owner: &[u8], kind: DocumentKind, id: &str, body_reads: &AtomicU64) -> Result<Option<LoadedDocument>, sqlx::Error> {
    let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND kind = $2 AND id = $3");
    let row = sqlx::query(sqlx::AssertSqlSafe(query)).bind(owner).bind(kind.wire_name()).bind(id).fetch_optional(executor).await?;
    Ok(row.as_ref().and_then(|row| loaded(row, body_reads)))
}

async fn document_meta_in(executor: impl sqlx::SqliteExecutor<'_>, owner: &[u8], kind: DocumentKind, id: &str) -> Result<Option<DocumentMeta>, sqlx::Error> {
    let query = format!("SELECT {DOCUMENT_META_COLUMNS} FROM documents WHERE account_id = $1 AND kind = $2 AND id = $3");
    let row = sqlx::query(sqlx::AssertSqlSafe(query)).bind(owner).bind(kind.wire_name()).bind(id).fetch_optional(executor).await?;
    Ok(row.as_ref().and_then(loaded_meta))
}

async fn mutate_in(connection: &mut SqliteConnection, account: AccountId, kind: DocumentKind, id: String, mutation: Mutation, now_ms: i64, body_reads: Arc<AtomicU64>) -> Result<Verdict<DocumentOutcome>, sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let counters = sqlx::query("SELECT document_seq, document_bytes, document_count, purged_through_seq FROM accounts WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM account_closures WHERE account_id = id)").bind(owner).fetch_optional(&mut *connection).await?;
    let Some(counters) = counters else { return Ok(Verdict::Rollback(DocumentOutcome::NotFound)) };
    let (document_seq, document_bytes, document_count, known_purged_through): (i64, i64, i64, i64) = (counters.get("document_seq"), counters.get("document_bytes"), counters.get("document_count"), counters.get("purged_through_seq"));
    let meta = document_meta_in(&mut *connection, owner, kind, &id).await?;
    let (loaded_for_patch, meta_row) = if needs_current_body(kind, meta, &mutation) {
        (document_in(&mut *connection, owner, kind, &id, &body_reads).await?, None)
    } else {
        (None, meta.map(DocumentMeta::as_row_without_body))
    };
    let current_row = loaded_for_patch.as_ref().map(|document| &document.row).or(meta_row.as_ref());
    let row = match decide(kind, current_row, mutation) {
        Decision::Write(row) => row,
        Decision::Conflict if meta.is_none() => return Ok(Verdict::Rollback(DocumentOutcome::Gone)),
        Decision::Conflict => {
            let latest = match loaded_for_patch {
                Some(document) => Some(document),
                None => document_in(&mut *connection, owner, kind, &id, &body_reads).await?,
            };
            return Ok(Verdict::Rollback(DocumentOutcome::Conflict(latest.map(|document| document.stored()))));
        }
        Decision::NotFound => return Ok(Verdict::Rollback(DocumentOutcome::NotFound)),
        Decision::Invalid(reason) => return Ok(Verdict::Rollback(DocumentOutcome::Invalid(reason))),
    };
    let becomes_live = !row.deleted && meta.is_none_or(|document| document.deleted);
    if let Some(cap) = kind.max_live_documents().filter(|_| becomes_live) {
        let live: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM documents WHERE account_id = $1 AND kind = $2 AND NOT deleted").bind(owner).bind(kind.wire_name()).fetch_one(&mut *connection).await?;
        if usize::try_from(live).unwrap_or(usize::MAX) >= cap {
            return Ok(Verdict::Rollback(DocumentOutcome::Invalid(KIND_FULL)));
        }
    }
    let old_size = meta.map_or(0, |document| document.size);
    let mut bytes = usize::try_from(document_bytes).unwrap_or(usize::MAX).saturating_sub(old_size).saturating_add(row.size);
    let mut purged_through = 0_i64;
    let mut count = usize::try_from(document_count).unwrap_or(usize::MAX).saturating_add(usize::from(meta.is_none()));
    if count > MAX_ACCOUNT_DOCUMENTS && meta.is_none() {
        let excess = i64::try_from(count - MAX_ACCOUNT_DOCUMENTS).unwrap_or(i64::MAX);
        let purged: Vec<(i64, i64)> = sqlx::query_as("DELETE FROM documents WHERE rowid IN (SELECT rowid FROM documents WHERE account_id = $1 AND deleted ORDER BY seq LIMIT $2) RETURNING size, seq")
            .bind(owner)
            .bind(excess)
            .fetch_all(&mut *connection)
            .await?;
        count -= purged.len();
        bytes = bytes.saturating_sub(purged.iter().map(|(size, _)| usize::try_from(*size).unwrap_or(0)).sum());
        purged_through = purged.iter().map(|(_, seq)| *seq).max().unwrap_or(0);
    }
    if bytes > ACCOUNT_DOCUMENT_BYTES || count > MAX_ACCOUNT_DOCUMENTS {
        return Ok(Verdict::Rollback(DocumentOutcome::AccountFull));
    }
    let seq = document_seq + 1;
    let row = if meta.is_none() { recreated_above(row, known_purged_through.max(purged_through)) } else { row };
    let body = row.body.as_ref().map(serde_json::to_string).transpose().map_err(encode_error)?;
    sqlx::query(
        "INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (account_id, kind, id) DO UPDATE SET version = EXCLUDED.version, deleted = EXCLUDED.deleted, body = EXCLUDED.body, size = EXCLUDED.size, seq = EXCLUDED.seq, updated_at_ms = EXCLUDED.updated_at_ms",
    )
    .bind(owner)
    .bind(kind.wire_name())
    .bind(&id)
    .bind(row.version)
    .bind(row.deleted)
    .bind(body)
    .bind(i64::try_from(row.size).unwrap_or(i64::MAX))
    .bind(seq)
    .bind(now_ms)
    .execute(&mut *connection)
    .await?;
    sqlx::query("UPDATE accounts SET document_seq = $1, document_bytes = $2, document_count = $3, purged_through_seq = MAX(purged_through_seq, $4) WHERE id = $5")
        .bind(seq)
        .bind(i64::try_from(bytes).unwrap_or(i64::MAX))
        .bind(i64::try_from(count).unwrap_or(i64::MAX))
        .bind(purged_through)
        .bind(owner)
        .execute(&mut *connection)
        .await?;
    let written = stored(kind, &id, &row, now_ms);
    let change = DocumentChange { seq, kind, id, version: row.version, deleted: row.deleted };
    Ok(Verdict::CommitAndAnnounce(DocumentOutcome::Written(written), AccountChange { account, change }))
}

impl SqliteStore {
    pub async fn document(&self, account: AccountId, kind: DocumentKind, id: &str) -> Result<Option<StoredDocument>, sqlx::Error> {
        Ok(document_in(&self.readers, account.as_bytes().as_slice(), kind, id, &self.document_body_reads).await?.map(|document| document.stored()))
    }

    pub async fn documents(&self, account: AccountId, kind: DocumentKind) -> Result<Vec<StoredDocument>, sqlx::Error> {
        let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND kind = $2 AND NOT deleted ORDER BY id");
        let rows = sqlx::query(sqlx::AssertSqlSafe(query)).bind(account.as_bytes().as_slice()).bind(kind.wire_name()).fetch_all(&self.readers).await?;
        Ok(rows.iter().filter_map(|row| loaded(row, &self.document_body_reads)).map(|document| document.stored()).collect())
    }

    pub async fn mutate_document(&self, account: AccountId, kind: DocumentKind, id: &str, mutation: Mutation, now_ms: i64) -> Result<DocumentOutcome, sqlx::Error> {
        let id = id.to_owned();
        let body_reads = Arc::clone(&self.document_body_reads);
        self.synced(move |connection| Box::pin(mutate_in(connection, account, kind, id, mutation, now_ms, body_reads))).await
    }

    pub async fn changes(&self, account: AccountId, after: i64, limit: usize) -> Result<DocumentChanges, sqlx::Error> {
        let mut snapshot = self.readers.begin().await?;
        let query = format!("SELECT {CHANGE_COLUMNS} FROM documents WHERE account_id = $1 AND seq > $2 ORDER BY seq LIMIT $3");
        let rows = sqlx::query(sqlx::AssertSqlSafe(query))
            .bind(account.as_bytes().as_slice())
            .bind(after)
            .bind(i64::try_from(limit + 1).unwrap_or(i64::MAX))
            .fetch_all(&mut *snapshot)
            .await?;
        let counters: Option<(i64, i64)> = sqlx::query_as("SELECT document_seq, purged_through_seq FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&mut *snapshot).await?;
        snapshot.commit().await?;
        let (head, purged_through) = counters.unwrap_or((0, 0));
        if after < purged_through {
            return Ok(resync_page(head));
        }
        Ok(page(rows.iter().filter_map(loaded_change).collect(), after, limit, head))
    }
}
