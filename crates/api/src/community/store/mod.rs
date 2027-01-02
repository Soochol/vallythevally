pub(crate) mod chat;
pub(crate) mod chat_erase;
pub(crate) mod chat_pause;
pub(crate) mod inbox;
pub(crate) mod level;
pub(crate) mod moderation;
pub(crate) mod posts;

pub(crate) use chat::{OutgoingChat, delete_chat, get_chat_message_for_viewer, list_chat, list_unseen_calls, mark_calls_seen, send_chat, toggle_chat_vote};
pub(crate) use chat_erase::{OpsChatFilter, count_erasable_chats, erase_chats, get_ops_chat, list_ops_chat};
pub(crate) use chat_pause::{lift_chat_pause, list_chat_pauses};
pub(crate) use inbox::{dismiss_broadcast, get_inbox, live_events_after, mark_inbox_read};
pub(crate) use level::{load_community_profile, load_my_level};
pub(crate) use moderation::{
    add_mute, create_broadcast, create_report, create_sanction, hide_comment, hide_post, lift_sanction, list_mutes, list_ops_broadcasts, list_ops_reports, list_sanctions, remove_mute,
    resolve_chat_reports, resolve_comment_reports, resolve_post_reports, retract_broadcast, set_editor_pick,
};
pub(crate) use posts::{create_comment, create_post, delete_comment, delete_post, get_post_detail, list_posts, load_image, store_image, toggle_vote};

use super::live::LiveRecord;
use super::model::{BroadcastKind, BroadcastSeverity, BroadcastView, ChatAuthorSanctionView, ChatPauseReason, FeedSort, PostCategory, PostKind, SanctionDuration};
use super::policy::{CHAT_RETENTION_MS, REPORT_RETENTION_MS};
use crate::secrets::random_string;
use crate::store::{Store, Verdict};
use contract::ticket::AccountId;
use sqlx::{Executor, QueryBuilder, Row, Sqlite, SqliteConnection};
use std::collections::{HashMap, HashSet};

const PUBLIC_NAME_CHUNK_SIZE: usize = 250;

pub(super) const POST_SELECT_COLS: &str = "p.id, p.kind, p.category, p.title, p.body, p.author_account, p.author_name_snapshot, p.pinned_notice, p.editor_pick, p.hidden, p.hidden_reason, p.auto_folded, p.vote_count, p.comment_count, p.report_count, p.created_at_ms, p.updated_at_ms";

#[derive(Debug, Clone)]
pub(crate) struct PostFilter {
    pub(crate) kind: Option<PostKind>,
    pub(crate) all_kinds: bool,
    pub(crate) feed: FeedSort,
    pub(crate) category: Option<PostCategory>,
    pub(crate) symbol: Option<String>,
    pub(crate) query: Option<String>,
    pub(crate) limit: usize,
    pub(crate) offset: usize,
}

pub(crate) enum CommunityWriteError {
    NotFound,
    Forbidden(&'static str),
    Sanctioned(String),
    ChatPaused { reason: ChatPauseReason, until_ms: i64 },
    Conflict(&'static str, &'static str),
    Invalid(&'static str),
    Cooldown(i64),
    Database(sqlx::Error),
}

impl From<sqlx::Error> for CommunityWriteError {
    fn from(error: sqlx::Error) -> Self {
        CommunityWriteError::Database(error)
    }
}

pub(super) fn is_operator_key(operators: &HashSet<AccountId>, key: Option<&str>) -> bool {
    key.and_then(|raw| AccountId::from_base64url(raw).ok()).is_some_and(|account| operators.contains(&account))
}

pub(crate) fn new_id(prefix: &str) -> String {
    format!("{prefix}_{}", random_string(18))
}

pub(super) async fn is_muted<'e, E: Executor<'e, Database = Sqlite>>(
    executor: E,
    viewer_key: &str,
    author_key: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM community_mutes WHERE account_id = $1 AND muted_account_id = $2)")
        .bind(viewer_key)
        .bind(author_key)
        .fetch_one(executor)
        .await
}

pub(super) async fn current_nickname_in(connection: &mut SqliteConnection, account: AccountId, read_before: String) -> Result<String, sqlx::Error> {
    let chosen: Option<Option<String>> = sqlx::query_scalar("SELECT chosen_nickname FROM accounts WHERE id = $1")
        .bind(account.as_bytes().as_slice())
        .fetch_optional(&mut *connection)
        .await?;
    Ok(chosen.flatten().unwrap_or(read_before))
}

pub(super) async fn active_sanction_in(connection: &mut SqliteConnection, account_key: &str, now_ms: i64) -> Result<Option<String>, sqlx::Error> {
    let row: Option<(String, Option<i64>)> = sqlx::query_as(
        "SELECT reason, expires_at_ms FROM community_sanctions WHERE account_id = $1 AND lifted_at_ms IS NULL AND (expires_at_ms IS NULL OR expires_at_ms > $2) ORDER BY created_at_ms DESC LIMIT 1",
    )
    .bind(account_key)
    .bind(now_ms)
    .fetch_optional(&mut *connection)
    .await?;
    Ok(row.map(|(reason, _)| reason))
}

pub(crate) async fn insert_live_event_in(
    connection: &mut SqliteConnection,
    kind: &str,
    target_account: Option<&str>,
    symbol: Option<&str>,
    payload: &str,
    created_at_ms: i64,
) -> Result<LiveRecord, sqlx::Error> {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO community_live_events (kind, target_account, symbol, payload, created_at_ms) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(kind)
    .bind(target_account)
    .bind(symbol)
    .bind(payload)
    .bind(created_at_ms)
    .fetch_one(&mut *connection)
    .await?;
    Ok(LiveRecord {
        id,
        kind: kind.to_owned(),
        target_account: target_account.map(str::to_owned),
        symbol: symbol.map(str::to_owned),
        payload: payload.to_owned(),
    })
}

pub(crate) async fn max_live_event_id(store: &Store) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COALESCE(MAX(id), 0) FROM community_live_events")
        .fetch_one(&store.readers)
        .await
}

pub(super) async fn purge_expired_chat_in(connection: &mut SqliteConnection, cutoff_ms: i64) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE community_chat_messages SET reply_to_id = NULL WHERE reply_to_id IN (SELECT id FROM community_chat_messages WHERE created_at_ms <= $1)",
    )
    .bind(cutoff_ms)
    .execute(&mut *connection)
    .await?;
    sqlx::query(
        "DELETE FROM community_chat_votes WHERE chat_id IN (SELECT id FROM community_chat_messages WHERE created_at_ms <= $1)",
    )
    .bind(cutoff_ms)
    .execute(&mut *connection)
    .await?;
    sqlx::query("DELETE FROM community_images WHERE id IN (SELECT image_id FROM community_chat_messages WHERE created_at_ms <= $1 AND image_id IS NOT NULL)")
        .bind(cutoff_ms)
        .execute(&mut *connection)
        .await?;
    sqlx::query("DELETE FROM community_chat_messages WHERE created_at_ms <= $1")
        .bind(cutoff_ms)
        .execute(&mut *connection)
        .await?;
    sqlx::query("DELETE FROM community_chat_pauses WHERE started_at_ms <= $1")
        .bind(cutoff_ms)
        .execute(&mut *connection)
        .await?;
    sqlx::query("DELETE FROM community_live_events WHERE created_at_ms <= $1")
        .bind(cutoff_ms)
        .execute(&mut *connection)
        .await?;
    Ok(())
}

pub(crate) async fn purge_expired_chat(store: &Store, now_ms: i64) -> Result<(), sqlx::Error> {
    let cutoff_ms = now_ms - CHAT_RETENTION_MS;
    let has_expired: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM community_chat_messages WHERE created_at_ms <= $1) OR EXISTS(SELECT 1 FROM community_live_events WHERE created_at_ms <= $1) OR EXISTS(SELECT 1 FROM community_chat_pauses WHERE started_at_ms <= $1)",
    )
    .bind(cutoff_ms)
    .fetch_one(&store.readers)
    .await?;
    if !has_expired {
        return Ok(());
    }
    store
        .synced(move |connection| {
            Box::pin(async move {
                purge_expired_chat_in(connection, cutoff_ms).await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
}

pub(crate) async fn purge_expired_reports(store: &Store, now_ms: i64) -> Result<(), sqlx::Error> {
    let cutoff_ms = now_ms - REPORT_RETENTION_MS;
    let has_expired: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM community_reports WHERE COALESCE(reviewed_at_ms, created_at_ms) <= $1)")
        .bind(cutoff_ms)
        .fetch_one(&store.readers)
        .await?;
    if !has_expired {
        return Ok(());
    }
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query("DELETE FROM community_reports WHERE COALESCE(reviewed_at_ms, created_at_ms) <= $1")
                    .bind(cutoff_ms)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
}

pub(super) fn broadcast_from_row(row: &sqlx::sqlite::SqliteRow, dismissed: bool, read: bool) -> Result<BroadcastView, sqlx::Error> {
    let kind_text: String = row.try_get("kind")?;
    let severity_text: String = row.try_get("severity")?;
    let kind = BroadcastKind::parse(&kind_text).ok_or_else(|| sqlx::Error::Decode(format!("unknown broadcast kind {kind_text}").into()))?;
    let severity = BroadcastSeverity::parse(&severity_text).ok_or_else(|| sqlx::Error::Decode(format!("unknown broadcast severity {severity_text}").into()))?;
    Ok(BroadcastView {
        id: row.try_get("id")?,
        kind,
        severity,
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        notice_post_id: row.try_get("notice_post_id")?,
        visible_until_ms: row.try_get("visible_until_ms")?,
        created_by: row.try_get("created_by")?,
        created_at_ms: row.try_get("created_at_ms")?,
        retracted_at_ms: row.try_get("retracted_at_ms")?,
        retracted_by: row.try_get("retracted_by")?,
        dismissed,
        read,
    })
}

pub(super) fn parse_sanction_view_row(row: &sqlx::sqlite::SqliteRow) -> Result<ChatAuthorSanctionView, sqlx::Error> {
    let duration_text: String = row.try_get("duration")?;
    let duration = SanctionDuration::parse(&duration_text)
        .ok_or_else(|| sqlx::Error::Decode(format!("unknown duration {duration_text}").into()))?;
    Ok(ChatAuthorSanctionView {
        id: row.try_get("id")?,
        duration,
        expires_at_ms: row.try_get("expires_at_ms")?,
    })
}

pub(super) async fn resolve_public_names(
    store: &Store,
    account_keys: &[String],
) -> Result<HashMap<String, String>, sqlx::Error> {
    let accounts: Vec<AccountId> = account_keys.iter().filter_map(|key| AccountId::from_base64url(key).ok()).collect();
    let mut names: HashMap<String, String> = HashMap::new();
    for chunk in accounts.chunks(PUBLIC_NAME_CHUNK_SIZE) {
        let mut qb = QueryBuilder::<Sqlite>::new("SELECT id, chosen_nickname FROM accounts WHERE chosen_nickname IS NOT NULL AND id IN (");
        let mut sep = qb.separated(", ");
        for account in chunk {
            sep.push_bind(account.as_bytes().as_slice());
        }
        qb.push(")");
        for row in qb.build().fetch_all(&store.readers).await? {
            let id: Vec<u8> = row.try_get("id")?;
            if let Ok(bytes) = id.try_into() {
                names.insert(AccountId::from_bytes(bytes).to_base64url(), row.try_get("chosen_nickname")?);
            }
        }
    }
    let unnamed: Vec<String> = account_keys.iter().filter(|key| !names.contains_key(*key)).cloned().collect();
    names.extend(latest_snapshot_names(store, &unnamed).await?);
    Ok(names)
}

async fn latest_snapshot_names(
    store: &Store,
    account_keys: &[String],
) -> Result<HashMap<String, String>, sqlx::Error> {
    let mut seen = HashSet::new();
    let unique_keys: Vec<&String> = account_keys.iter().filter(|key| seen.insert(key.as_str())).collect();
    let mut fallback_names: HashMap<String, String> = HashMap::new();
    for chunk in unique_keys.chunks(PUBLIC_NAME_CHUNK_SIZE) {
        let mut snap_qb = QueryBuilder::<Sqlite>::new(
            "SELECT account_key, author_name_snapshot FROM (SELECT account_id AS account_key, author_name_snapshot, created_at_ms FROM community_chat_messages WHERE account_id IN (",
        );
        let mut sep = snap_qb.separated(", ");
        for key in chunk {
            sep.push_bind(*key);
        }
        snap_qb.push(") UNION ALL SELECT author_account AS account_key, author_name_snapshot, created_at_ms FROM community_posts WHERE author_account IN (");
        let mut sep = snap_qb.separated(", ");
        for key in chunk {
            sep.push_bind(*key);
        }
        snap_qb.push(") UNION ALL SELECT author_account AS account_key, author_name_snapshot, created_at_ms FROM community_comments WHERE author_account IN (");
        let mut sep = snap_qb.separated(", ");
        for key in chunk {
            sep.push_bind(*key);
        }
        snap_qb.push(")) WHERE trim(author_name_snapshot) != '' ORDER BY created_at_ms DESC");
        for row in snap_qb.build().fetch_all(&store.readers).await? {
            let key: String = row.try_get("account_key")?;
            if fallback_names.contains_key(&key) {
                continue;
            }
            let snapshot: String = row.try_get("author_name_snapshot")?;
            let trimmed = snapshot.trim();
            if !trimmed.is_empty() {
                fallback_names.insert(key, trimmed.to_owned());
            }
        }
    }
    Ok(fallback_names)
}
