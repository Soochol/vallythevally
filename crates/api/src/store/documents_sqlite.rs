use super::sqlite::{SqliteStore, account_id, encode_error};
use super::sqlite_writer::Verdict;
use super::{AccountChange, DocumentOutcome, KIND_FULL, page, resync_page, stored};
use crate::documents::{Decision, DocumentRow, Mutation, decide, recreated_above};
use contract::documents::{ACCOUNT_DOCUMENT_BYTES, DocumentChange, DocumentChanges, DocumentKind, MAX_ACCOUNT_DOCUMENTS, StoredDocument};
use contract::ticket::AccountId;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqliteConnection};

const DOCUMENT_COLUMNS: &str = "kind, id, version, deleted, body, size, seq, updated_at_ms";

struct LoadedDocument {
    kind: DocumentKind,
    id: String,
    row: DocumentRow,
    seq: i64,
    updated_at_ms: i64,
}

fn loaded(row: &SqliteRow) -> Option<LoadedDocument> {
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

async fn document_in(executor: impl sqlx::SqliteExecutor<'_>, owner: &[u8], kind: DocumentKind, id: &str) -> Result<Option<LoadedDocument>, sqlx::Error> {
    let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND kind = $2 AND id = $3");
    let row = sqlx::query(sqlx::AssertSqlSafe(query)).bind(owner).bind(kind.wire_name()).bind(id).fetch_optional(executor).await?;
    Ok(row.as_ref().and_then(loaded))
}

async fn mutate_in(connection: &mut SqliteConnection, account: AccountId, kind: DocumentKind, id: String, mutation: Mutation, now_ms: i64) -> Result<Verdict<DocumentOutcome>, sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let counters = sqlx::query("SELECT document_seq, document_bytes, document_count, purged_through_seq FROM accounts WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM account_closures WHERE account_id = id)").bind(owner).fetch_optional(&mut *connection).await?;
    let Some(counters) = counters else { return Ok(Verdict::Rollback(DocumentOutcome::NotFound)) };
    let (document_seq, document_bytes, document_count, known_purged_through): (i64, i64, i64, i64) = (counters.get("document_seq"), counters.get("document_bytes"), counters.get("document_count"), counters.get("purged_through_seq"));
    let current = document_in(&mut *connection, owner, kind, &id).await?;
    let row = match decide(kind, current.as_ref().map(|document| &document.row), mutation) {
        Decision::Write(row) => row,
        Decision::Conflict if current.is_none() => return Ok(Verdict::Rollback(DocumentOutcome::Gone)),
        Decision::Conflict => return Ok(Verdict::Rollback(DocumentOutcome::Conflict(current.map(|document| document.stored())))),
        Decision::NotFound => return Ok(Verdict::Rollback(DocumentOutcome::NotFound)),
        Decision::Invalid(reason) => return Ok(Verdict::Rollback(DocumentOutcome::Invalid(reason))),
    };
    let becomes_live = !row.deleted && current.as_ref().is_none_or(|document| document.row.deleted);
    if let Some(cap) = kind.max_live_documents().filter(|_| becomes_live) {
        let live: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM documents WHERE account_id = $1 AND kind = $2 AND NOT deleted").bind(owner).bind(kind.wire_name()).fetch_one(&mut *connection).await?;
        if usize::try_from(live).unwrap_or(usize::MAX) >= cap {
            return Ok(Verdict::Rollback(DocumentOutcome::Invalid(KIND_FULL)));
        }
    }
    let old_size = current.as_ref().map_or(0, |document| document.row.size);
    let mut bytes = usize::try_from(document_bytes).unwrap_or(usize::MAX).saturating_sub(old_size).saturating_add(row.size);
    let mut purged_through = 0_i64;
    let mut count = usize::try_from(document_count).unwrap_or(usize::MAX).saturating_add(usize::from(current.is_none()));
    if count > MAX_ACCOUNT_DOCUMENTS && current.is_none() {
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
    let row = if current.is_none() { recreated_above(row, known_purged_through.max(purged_through)) } else { row };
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
        Ok(document_in(&self.readers, account.as_bytes().as_slice(), kind, id).await?.map(|document| document.stored()))
    }

    pub async fn documents(&self, account: AccountId, kind: DocumentKind) -> Result<Vec<StoredDocument>, sqlx::Error> {
        let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND kind = $2 AND NOT deleted ORDER BY id");
        let rows = sqlx::query(sqlx::AssertSqlSafe(query)).bind(account.as_bytes().as_slice()).bind(kind.wire_name()).fetch_all(&self.readers).await?;
        Ok(rows.iter().filter_map(loaded).map(|document| document.stored()).collect())
    }

    pub async fn documents_of_kind(&self, kind: DocumentKind) -> Result<Vec<(AccountId, StoredDocument)>, sqlx::Error> {
        let query = format!("SELECT account_id, {DOCUMENT_COLUMNS} FROM documents WHERE kind = $1 AND NOT deleted AND NOT EXISTS (SELECT 1 FROM account_closures WHERE account_id = documents.account_id) ORDER BY account_id, id");
        let rows = sqlx::query(sqlx::AssertSqlSafe(query)).bind(kind.wire_name()).fetch_all(&self.readers).await?;
        Ok(rows
            .iter()
            .filter_map(|row| {
                let id: String = row.get("id");
                let document = account_id(row.get("account_id")).zip(loaded(row));
                if document.is_none() {
                    tracing::error!(kind = kind.wire_name(), id, "읽지 못하는 문서 행이라 예약 실행에서 뺐다");
                }
                document.map(|(owner, row)| (owner, row.stored()))
            })
            .collect())
    }

    pub async fn mutate_document(&self, account: AccountId, kind: DocumentKind, id: &str, mutation: Mutation, now_ms: i64) -> Result<DocumentOutcome, sqlx::Error> {
        let id = id.to_owned();
        self.synced(move |connection| Box::pin(mutate_in(connection, account, kind, id, mutation, now_ms))).await
    }

    pub async fn changes(&self, account: AccountId, after: i64, limit: usize) -> Result<DocumentChanges, sqlx::Error> {
        let mut snapshot = self.readers.begin().await?;
        let query = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE account_id = $1 AND seq > $2 ORDER BY seq LIMIT $3");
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
        Ok(page(rows.iter().filter_map(loaded).map(|document| document.change()).collect(), after, limit, head))
    }
}
