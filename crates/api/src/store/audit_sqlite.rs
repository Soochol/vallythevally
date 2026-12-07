use super::gateway_drain::{GATEWAY_EVENT_TYPES, GatewayDrain, event_type_name};
use super::sqlite::{SqliteStore, account_id, corrupt, decode_error, encode_error};
use super::sqlite_writer::Verdict;
use super::{CatalogPublishOutcome, CatalogPublishVia, CatalogPublisher, CatalogVersionRecord, audit_page_of, catalog_audit_event, catalog_diff_counts};
use contract::audit::{AuditEntry, AuditEvent, AuditHash, AuditPage, AuditRecord};
use contract::device::DeviceKeyFingerprint;
use contract::heatmap_catalog::{CatalogTheme, HeatmapCatalog};
use contract::ticket::AccountId;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqliteConnection};

const CURRENT_CATALOG: &str = "SELECT version, body, updated_at_ms FROM heatmap_catalog WHERE singleton = 1";

fn audit_hash(bytes: Vec<u8>) -> Result<AuditHash, sqlx::Error> {
    bytes.try_into().map(AuditHash::from_bytes).map_err(|_| sqlx::Error::Protocol("감사 해시 길이가 32바이트가 아니다".into()))
}

pub(super) async fn append_audit_in(connection: &mut SqliteConnection, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
    let owner = account.as_bytes().as_slice();
    let head: Option<(i64, Vec<u8>)> = sqlx::query_as("SELECT audit_seq, audit_head FROM accounts WHERE id = $1").bind(owner).fetch_optional(&mut *connection).await?;
    let Some((head_seq, head_hash)) = head else { return Ok(()) };
    let seq = head_seq + 1;
    let event_type = event_type_name(&event).ok_or_else(|| corrupt("audit_log.event_type"))?;
    let record = AuditRecord::seal(audit_hash(head_hash)?, &AuditEntry { seq, at_ms, device_key, event });
    sqlx::query("INSERT INTO audit_log (account_id, seq, prev_hash, hash, entry, at_ms, event_type) VALUES ($1, $2, $3, $4, $5, $6, $7)")
        .bind(owner)
        .bind(seq)
        .bind(record.prev_hash.as_bytes().as_slice())
        .bind(record.hash.as_bytes().as_slice())
        .bind(&record.entry)
        .bind(at_ms)
        .bind(event_type)
        .execute(&mut *connection)
        .await?;
    sqlx::query("UPDATE accounts SET audit_seq = $1, audit_head = $2 WHERE id = $3").bind(seq).bind(record.hash.as_bytes().as_slice()).bind(owner).execute(&mut *connection).await?;
    Ok(())
}

fn catalog_from_row(row: &SqliteRow) -> Result<HeatmapCatalog, sqlx::Error> {
    let themes: Vec<CatalogTheme> = serde_json::from_str(row.get::<&str, _>("body")).map_err(decode_error)?;
    Ok(HeatmapCatalog { version: row.get("version"), updated_at_ms: row.get("updated_at_ms"), themes })
}

async fn publish_in(connection: &mut SqliteConnection, base_version: i64, themes: Vec<CatalogTheme>, note: Option<String>, publisher: CatalogPublisher, at_ms: i64) -> Result<Verdict<CatalogPublishOutcome>, sqlx::Error> {
    let current = match sqlx::query(CURRENT_CATALOG).fetch_optional(&mut *connection).await? {
        Some(row) => catalog_from_row(&row)?,
        None => HeatmapCatalog::empty(),
    };
    if current.version != base_version {
        return Ok(Verdict::Rollback(CatalogPublishOutcome::Conflict(current)));
    }
    let next_version = current.version + 1;
    let diff = catalog_diff_counts(&current.themes, &themes);
    let body = serde_json::to_string(&themes).map_err(encode_error)?;
    let size = i64::try_from(body.len()).map_err(encode_error)?;
    let actor_account = publisher.account();
    let actor = actor_account.as_ref().map(|account| account.as_bytes().as_slice());
    sqlx::query("INSERT INTO heatmap_catalog (singleton, version, body, size, updated_at_ms, updated_by) VALUES (1, $1, $2, $3, $4, $5) ON CONFLICT (singleton) DO UPDATE SET version = EXCLUDED.version, body = EXCLUDED.body, size = EXCLUDED.size, updated_at_ms = EXCLUDED.updated_at_ms, updated_by = EXCLUDED.updated_by")
        .bind(next_version)
        .bind(&body)
        .bind(size)
        .bind(at_ms)
        .bind(actor)
        .execute(&mut *connection)
        .await?;
    sqlx::query("INSERT INTO heatmap_catalog_versions (version, body, published_at_ms, published_by, via, note, added, removed, changed) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)")
        .bind(next_version)
        .bind(&body)
        .bind(at_ms)
        .bind(actor)
        .bind(publisher.via().as_str())
        .bind(note.as_deref())
        .bind(i32::from(diff.added))
        .bind(i32::from(diff.removed))
        .bind(i32::from(diff.changed))
        .execute(&mut *connection)
        .await?;
    if let CatalogPublisher::Session { account, device_key } = publisher {
        append_audit_in(connection, account, at_ms, device_key, catalog_audit_event(next_version, &themes, diff)).await?;
    }
    Ok(Verdict::Commit(CatalogPublishOutcome::Published(HeatmapCatalog { version: next_version, updated_at_ms: at_ms, themes })))
}

pub(super) fn gateway_events_query() -> String {
    let types = GATEWAY_EVENT_TYPES.iter().map(|name| format!("'{name}'")).collect::<Vec<_>>().join(", ");
    format!("SELECT COUNT(*), MAX(at_ms) FROM audit_log WHERE event_type IN ({types}) AND at_ms >= $1")
}

impl SqliteStore {
    pub async fn append_audit(&self, account: AccountId, at_ms: i64, device_key: Option<DeviceKeyFingerprint>, event: AuditEvent) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                append_audit_in(connection, account, at_ms, device_key, event).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
    }

    pub async fn audit_page(&self, account: AccountId, after: i64, limit: usize) -> Result<AuditPage, sqlx::Error> {
        let mut snapshot = self.readers.begin().await?;
        let rows = sqlx::query("SELECT seq, prev_hash, hash, entry FROM audit_log WHERE account_id = $1 AND seq > $2 ORDER BY seq LIMIT $3")
            .bind(account.as_bytes().as_slice())
            .bind(after)
            .bind(i64::try_from(limit + 1).unwrap_or(i64::MAX))
            .fetch_all(&mut *snapshot)
            .await?;
        let records = rows
            .into_iter()
            .map(|row| Ok(AuditRecord { seq: row.get("seq"), prev_hash: audit_hash(row.get("prev_hash"))?, hash: audit_hash(row.get("hash"))?, entry: row.get("entry") }))
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
        let head: Option<(i64, Vec<u8>)> = sqlx::query_as("SELECT audit_seq, audit_head FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_optional(&mut *snapshot).await?;
        snapshot.commit().await?;
        let (head_seq, head_hash) = match head {
            Some((seq, hash)) => (seq, audit_hash(hash)?),
            None => (0, AuditHash::GENESIS),
        };
        Ok(audit_page_of(records, after, limit, head_seq, head_hash))
    }

    pub async fn heatmap_catalog(&self) -> Result<HeatmapCatalog, sqlx::Error> {
        match sqlx::query(CURRENT_CATALOG).fetch_optional(&self.readers).await? {
            Some(row) => catalog_from_row(&row),
            None => Ok(HeatmapCatalog::empty()),
        }
    }

    pub async fn publish_heatmap_catalog(&self, base_version: i64, themes: Vec<CatalogTheme>, note: Option<String>, publisher: CatalogPublisher, at_ms: i64) -> Result<CatalogPublishOutcome, sqlx::Error> {
        self.synced(move |connection| Box::pin(publish_in(connection, base_version, themes, note, publisher, at_ms))).await
    }

    pub async fn heatmap_catalog_versions(&self) -> Result<Vec<CatalogVersionRecord>, sqlx::Error> {
        let rows = sqlx::query("SELECT version, body, published_at_ms, published_by, via, note, added, removed, changed FROM heatmap_catalog_versions ORDER BY version ASC")
            .fetch_all(&self.readers)
            .await?;
        rows.iter()
            .map(|row| {
                let themes: Vec<CatalogTheme> = serde_json::from_str(row.get::<&str, _>("body")).map_err(decode_error)?;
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

    pub async fn gateway_drain(&self, since_ms: i64, unresolved_since_ms: i64) -> Result<GatewayDrain, sqlx::Error> {
        let mut snapshot = self.readers.begin().await?;
        let (count, last): (i64, Option<i64>) = sqlx::query_as(sqlx::AssertSqlSafe(gateway_events_query())).bind(since_ms).fetch_one(&mut *snapshot).await?;
        let unresolved: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM order_intents WHERE origin = 'gateway' AND result IS NULL AND at_ms >= $1").bind(unresolved_since_ms).fetch_one(&mut *snapshot).await?;
        snapshot.commit().await?;
        Ok(GatewayDrain { events: u64::try_from(count).unwrap_or(0), last_event_at_ms: last, unresolved_intents: u64::try_from(unresolved).unwrap_or(0) })
    }
}
