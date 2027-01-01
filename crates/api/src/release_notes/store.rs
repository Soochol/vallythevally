use super::model::{ReleaseItem, ReleaseMark, ReleaseNoteView, ReleaseVersion};
use crate::community::store::new_id;
use crate::store::{Store, Verdict, encode_error};
use contract::ticket::AccountId;
use sqlx::Row;

const SHOWN_RELEASES: i64 = 60;
const UNUSED_IMAGE_KEEP_MS: i64 = 24 * 3_600_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NoteChange {
    Done,
    NotFound,
    Empty,
    Published,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FirstState {
    Draft,
    Published,
}

pub(crate) struct Marks {
    pub(crate) read_through_ms: i64,
    pub(crate) popup_through_ms: i64,
}

fn note_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<ReleaseNoteView, sqlx::Error> {
    let items: String = row.try_get("items")?;
    Ok(ReleaseNoteView {
        version: row.try_get("version")?,
        big: row.try_get::<i64, _>("big")? != 0,
        items: serde_json::from_str(&items).map_err(|error| sqlx::Error::Decode(Box::new(error)))?,
        published_at_ms: row.try_get("published_at_ms")?,
    })
}

pub(crate) async fn published(store: &Store) -> Result<Vec<ReleaseNoteView>, sqlx::Error> {
    let rows = sqlx::query("SELECT version, big, items, published_at_ms FROM release_notes WHERE published_at_ms IS NOT NULL ORDER BY version_order DESC LIMIT $1")
        .bind(SHOWN_RELEASES)
        .fetch_all(&store.readers)
        .await?;
    rows.iter().map(note_from_row).collect()
}

pub(crate) async fn all(store: &Store) -> Result<Vec<ReleaseNoteView>, sqlx::Error> {
    let rows = sqlx::query("SELECT version, big, items, published_at_ms FROM release_notes ORDER BY version_order DESC LIMIT $1")
        .bind(SHOWN_RELEASES)
        .fetch_all(&store.readers)
        .await?;
    rows.iter().map(note_from_row).collect()
}

pub(crate) async fn marks(store: &Store, account: AccountId) -> Result<Marks, sqlx::Error> {
    let joined_ms = store.account_created_at(account).await?.unwrap_or(0) * 1_000;
    let stored: Option<(i64, i64)> = sqlx::query_as("SELECT read_through_ms, popup_through_ms FROM release_note_marks WHERE account_id = $1")
        .bind(account.to_base64url())
        .fetch_optional(&store.readers)
        .await?;
    let (read, popup) = stored.unwrap_or((0, 0));
    let read_through_ms = read.max(joined_ms);
    Ok(Marks { read_through_ms, popup_through_ms: popup.max(read_through_ms) })
}

pub(crate) async fn mark(store: &Store, account: AccountId, mark: ReleaseMark, through_ms: i64) -> Result<(), sqlx::Error> {
    let account_key = account.to_base64url();
    let read_through_ms = if mark == ReleaseMark::Read { through_ms } else { 0 };
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query(
                    "INSERT INTO release_note_marks (account_id, read_through_ms, popup_through_ms) VALUES ($1, $2, $3) ON CONFLICT (account_id) DO UPDATE SET read_through_ms = MAX(read_through_ms, excluded.read_through_ms), popup_through_ms = MAX(popup_through_ms, excluded.popup_through_ms)",
                )
                .bind(&account_key)
                .bind(read_through_ms)
                .bind(through_ms)
                .execute(&mut *connection)
                .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
}

pub(crate) async fn save(store: &Store, version: ReleaseVersion, big: bool, items: Vec<ReleaseItem>, now_ms: i64) -> Result<(), sqlx::Error> {
    let items = serde_json::to_string(&items).map_err(encode_error)?;
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query(
                    "INSERT INTO release_notes (version, version_order, big, items, created_at_ms, updated_at_ms) VALUES ($1, $2, $3, $4, $5, $5) ON CONFLICT (version) DO UPDATE SET big = excluded.big, items = excluded.items, updated_at_ms = excluded.updated_at_ms",
                )
                .bind(&version.text)
                .bind(version.order)
                .bind(i64::from(big))
                .bind(&items)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
}

pub(crate) async fn add(store: &Store, version: ReleaseVersion, big: bool, items: Vec<ReleaseItem>, first: FirstState, now_ms: i64) -> Result<bool, sqlx::Error> {
    let items = serde_json::to_string(&items).map_err(encode_error)?;
    let published_at_ms = (first == FirstState::Published).then_some(now_ms);
    store
        .synced(move |connection| {
            Box::pin(async move {
                let added = sqlx::query("INSERT INTO release_notes (version, version_order, big, items, created_at_ms, updated_at_ms, published_at_ms) VALUES ($1, $2, $3, $4, $5, $5, $6) ON CONFLICT (version) DO NOTHING")
                    .bind(&version.text)
                    .bind(version.order)
                    .bind(i64::from(big))
                    .bind(&items)
                    .bind(now_ms)
                    .bind(published_at_ms)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                Ok(Verdict::Commit(added > 0))
            })
        })
        .await
}

pub(crate) async fn publish(store: &Store, version: ReleaseVersion, operator: AccountId, now_ms: i64) -> Result<NoteChange, sqlx::Error> {
    let operator_key = operator.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let found: Option<(String, Option<i64>)> = sqlx::query_as("SELECT items, published_at_ms FROM release_notes WHERE version = $1")
                    .bind(&version.text)
                    .fetch_optional(&mut *connection)
                    .await?;
                match found {
                    None => return Ok(Verdict::Rollback(NoteChange::NotFound)),
                    Some((_, Some(_))) => return Ok(Verdict::Rollback(NoteChange::Published)),
                    Some((items, None)) if items == "[]" => return Ok(Verdict::Rollback(NoteChange::Empty)),
                    Some(_) => {}
                }
                sqlx::query("UPDATE release_notes SET published_at_ms = $2, published_by = $3 WHERE version = $1")
                    .bind(&version.text)
                    .bind(now_ms)
                    .bind(&operator_key)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(NoteChange::Done))
            })
        })
        .await
}

pub(crate) async fn retract(store: &Store, version: ReleaseVersion) -> Result<NoteChange, sqlx::Error> {
    change_one(store, "UPDATE release_notes SET published_at_ms = NULL, published_by = NULL WHERE version = $1", version).await
}

pub(crate) async fn delete_draft(store: &Store, version: ReleaseVersion) -> Result<NoteChange, sqlx::Error> {
    change_one(store, "DELETE FROM release_notes WHERE version = $1 AND published_at_ms IS NULL", version).await
}

async fn change_one(store: &Store, statement: &'static str, version: ReleaseVersion) -> Result<NoteChange, sqlx::Error> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let changed = sqlx::query(statement).bind(&version.text).execute(&mut *connection).await?.rows_affected();
                Ok(Verdict::Commit(if changed > 0 { NoteChange::Done } else { NoteChange::NotFound }))
            })
        })
        .await
}

pub(crate) async fn save_image(store: &Store, mime: &'static str, bytes: Vec<u8>, now_ms: i64) -> Result<String, sqlx::Error> {
    let id = new_id("rel");
    let saved = id.clone();
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query("DELETE FROM release_note_images WHERE created_at_ms < $1 AND NOT EXISTS (SELECT 1 FROM release_notes WHERE instr(items, release_note_images.id) > 0)")
                    .bind(now_ms - UNUSED_IMAGE_KEEP_MS)
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("INSERT INTO release_note_images (id, mime, bytes, created_at_ms) VALUES ($1, $2, $3, $4)")
                    .bind(&id)
                    .bind(mime)
                    .bind(&bytes)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await?;
    Ok(saved)
}

pub(crate) async fn image(store: &Store, id: &str) -> Result<Option<(String, Vec<u8>)>, sqlx::Error> {
    sqlx::query_as("SELECT mime, bytes FROM release_note_images WHERE id = $1").bind(id).fetch_optional(&store.readers).await
}
