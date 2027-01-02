use super::super::live::LiveRecord;
use super::super::model::{ChatEraseScope, CountChatResponse, OpsChatDetailResponse, OpsChatItemView, OpsChatListResponse, ReportTargetKind};
use super::super::policy::CHAT_RETENTION_MS;
use super::chat::{CHAT_SELECT_COLS, ChatRow, chat_row_from_sqlite, project_chat_messages};
use super::insert_live_event_in;
use super::moderation::mark_open_reports_reviewed_in;
use crate::store::{Store, Verdict, append_audit_in, encode_error};
use contract::audit::AuditEvent;
use contract::device::DeviceKeyFingerprint;
use contract::ticket::AccountId;
use sqlx::{QueryBuilder, Sqlite, SqliteConnection};
use std::collections::{HashMap, HashSet};

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 24 * HOUR_MS;
const NEIGHBORS_EACH_SIDE: i64 = 3;

pub(crate) struct OpsChatFilter {
    pub(crate) limit: usize,
    pub(crate) before: Option<i64>,
    pub(crate) text: Option<String>,
}

pub(crate) struct ErasedChats {
    pub(crate) count: usize,
    pub(crate) live_event: Option<LiveRecord>,
}

fn select_live_rows(cutoff_ms: i64) -> QueryBuilder<Sqlite> {
    let mut qb = QueryBuilder::<Sqlite>::new("SELECT ");
    qb.push(CHAT_SELECT_COLS);
    qb.push(" FROM community_chat_messages m WHERE m.deleted_at_ms IS NULL AND m.created_at_ms > ");
    qb.push_bind(cutoff_ms);
    qb
}

async fn fetch_rows(store: &Store, mut query: QueryBuilder<Sqlite>) -> Result<Vec<ChatRow>, sqlx::Error> {
    query.build().fetch_all(&store.readers).await?.iter().map(chat_row_from_sqlite).collect()
}

async fn with_report_counts(
    store: &Store,
    rows: Vec<ChatRow>,
    viewer: AccountId,
    now_ms: i64,
    operators: &HashSet<AccountId>,
) -> Result<Vec<OpsChatItemView>, sqlx::Error> {
    let messages = project_chat_messages(store, rows, viewer, now_ms, operators).await?;
    let ids: Vec<String> = messages.iter().map(|message| message.id.to_string()).collect();
    let counts: HashMap<String, i64> =
        sqlx::query_as("SELECT target_id, COUNT(*) FROM community_reports WHERE target_kind = $1 AND target_id IN (SELECT value FROM json_each($2)) GROUP BY target_id")
            .bind(ReportTargetKind::Chat.as_str())
            .bind(serde_json::to_string(&ids).map_err(encode_error)?)
            .fetch_all(&store.readers)
            .await?
            .into_iter()
            .collect();
    Ok(messages
        .into_iter()
        .map(|message| OpsChatItemView { report_count: counts.get(&message.id.to_string()).copied().unwrap_or(0), message })
        .collect())
}

pub(crate) async fn list_ops_chat(
    store: &Store,
    viewer: AccountId,
    filter: OpsChatFilter,
    now_ms: i64,
    operators: &HashSet<AccountId>,
) -> Result<OpsChatListResponse, sqlx::Error> {
    let mut qb = select_live_rows(now_ms - CHAT_RETENTION_MS);
    if let Some(before) = filter.before {
        qb.push(" AND m.id < ").push_bind(before);
    }
    if let Some(text) = filter.text {
        qb.push(" AND (instr(lower(m.body), lower(").push_bind(text.clone());
        qb.push(")) > 0 OR instr(lower(m.author_name_snapshot), lower(").push_bind(text);
        qb.push(")) > 0)");
    }
    qb.push(" ORDER BY m.id DESC LIMIT ").push_bind(i64::try_from(filter.limit + 1).unwrap_or(i64::MAX));
    let mut rows = fetch_rows(store, qb).await?;
    let has_more = rows.len() > filter.limit;
    rows.truncate(filter.limit);
    Ok(OpsChatListResponse { messages: with_report_counts(store, rows, viewer, now_ms, operators).await?, has_more })
}

pub(crate) async fn get_ops_chat(
    store: &Store,
    viewer: AccountId,
    chat_id: i64,
    now_ms: i64,
    operators: &HashSet<AccountId>,
) -> Result<Option<OpsChatDetailResponse>, sqlx::Error> {
    let cutoff_ms = now_ms - CHAT_RETENTION_MS;
    let mut earlier = select_live_rows(cutoff_ms);
    earlier.push(" AND m.id <= ").push_bind(chat_id);
    earlier.push(" ORDER BY m.id DESC LIMIT ").push_bind(NEIGHBORS_EACH_SIDE + 1);
    let mut rows = fetch_rows(store, earlier).await?;
    let Some(chosen) = rows.first().filter(|row| row.id == chat_id) else {
        return Ok(None);
    };
    let author = chosen.account_id.clone();
    rows.reverse();
    let mut later = select_live_rows(cutoff_ms);
    later.push(" AND m.id > ").push_bind(chat_id);
    later.push(" ORDER BY m.id LIMIT ").push_bind(NEIGHBORS_EACH_SIDE);
    rows.extend(fetch_rows(store, later).await?);
    let author_message_count = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_messages WHERE account_id = $1 AND deleted_at_ms IS NULL AND created_at_ms > $2")
        .bind(author)
        .bind(cutoff_ms)
        .fetch_one(&store.readers)
        .await?;
    Ok(Some(OpsChatDetailResponse { conversation: with_report_counts(store, rows, viewer, now_ms, operators).await?, author_message_count }))
}

fn push_scope(qb: &mut QueryBuilder<Sqlite>, scope: &ChatEraseScope, as_of_ms: i64) -> Result<(), sqlx::Error> {
    qb.push(" FROM community_chat_messages m WHERE m.deleted_at_ms IS NULL AND m.created_at_ms <= ").push_bind(as_of_ms);
    match scope {
        ChatEraseScope::Messages { ids } => {
            qb.push(" AND m.id IN (SELECT value FROM json_each(").push_bind(serde_json::to_string(ids).map_err(encode_error)?).push("))");
        }
        ChatEraseScope::Author { account_id } => {
            qb.push(" AND m.account_id = ").push_bind(account_id.trim().to_owned());
        }
        ChatEraseScope::Recent { hours } => {
            qb.push(" AND m.created_at_ms > ").push_bind(as_of_ms - hours * HOUR_MS);
        }
        ChatEraseScope::Older { days } => {
            qb.push(" AND m.created_at_ms <= ").push_bind(as_of_ms - days * DAY_MS);
        }
        ChatEraseScope::All => {}
    }
    Ok(())
}

pub(crate) async fn count_erasable_chats(store: &Store, scope: ChatEraseScope, now_ms: i64) -> Result<CountChatResponse, sqlx::Error> {
    let mut qb = QueryBuilder::<Sqlite>::new("SELECT COUNT(*), COUNT(CASE WHEN EXISTS(SELECT 1 FROM community_reports r WHERE r.target_kind = ");
    qb.push_bind(ReportTargetKind::Chat.as_str());
    qb.push(" AND r.target_id = CAST(m.id AS TEXT)) THEN 1 END)");
    push_scope(&mut qb, &scope, now_ms)?;
    let (count, reported_count) = qb.build_query_as().fetch_one(&store.readers).await?;
    Ok(CountChatResponse { count, reported_count, as_of_ms: now_ms })
}

pub(crate) async fn erase_chats(
    store: &Store,
    operator: AccountId,
    device_key: Option<DeviceKeyFingerprint>,
    scope: ChatEraseScope,
    as_of_ms: i64,
    now_ms: i64,
) -> Result<ErasedChats, sqlx::Error> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let mut qb = QueryBuilder::<Sqlite>::new("SELECT m.id");
                push_scope(&mut qb, &scope, as_of_ms)?;
                qb.push(" ORDER BY m.id");
                let ids: Vec<i64> = qb.build_query_scalar().fetch_all(&mut *connection).await?;
                if ids.is_empty() {
                    return Ok(Verdict::Rollback(ErasedChats { count: 0, live_event: None }));
                }
                let live_event = erase_chats_in(connection, operator, device_key, &scope.label(), &ids, now_ms).await?;
                Ok(Verdict::Commit(ErasedChats { count: ids.len(), live_event: Some(live_event) }))
            })
        })
        .await
}

pub(super) async fn erase_chats_in(
    connection: &mut SqliteConnection,
    operator: AccountId,
    device_key: Option<DeviceKeyFingerprint>,
    scope: &str,
    ids: &[i64],
    now_ms: i64,
) -> Result<LiveRecord, sqlx::Error> {
    let encoded = serde_json::to_string(ids).map_err(encode_error)?;
    for statement in [
        "DELETE FROM community_images WHERE id IN (SELECT image_id FROM community_chat_messages WHERE image_id IS NOT NULL AND id IN (SELECT value FROM json_each($1)))",
        "DELETE FROM community_chat_mentions WHERE chat_id IN (SELECT value FROM json_each($1))",
        "DELETE FROM community_chat_calls WHERE chat_id IN (SELECT value FROM json_each($1))",
    ] {
        sqlx::query(statement).bind(&encoded).execute(&mut *connection).await?;
    }
    sqlx::query("UPDATE community_chat_messages SET body = '', deleted_at_ms = $2, hidden = 1 WHERE id IN (SELECT value FROM json_each($1))")
        .bind(&encoded)
        .bind(now_ms)
        .execute(&mut *connection)
        .await?;
    let reported: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT target_id FROM community_reports WHERE target_kind = $1 AND status = 'open' AND target_id IN (SELECT CAST(value AS TEXT) FROM json_each($2))",
    )
    .bind(ReportTargetKind::Chat.as_str())
    .bind(&encoded)
    .fetch_all(&mut *connection)
    .await?;
    for target_id in reported {
        mark_open_reports_reviewed_in(connection, operator, ReportTargetKind::Chat, &target_id, now_ms).await?;
    }
    append_audit_in(
        connection,
        operator,
        now_ms,
        device_key,
        AuditEvent::ChatErased { scope: scope.to_owned(), messages: u32::try_from(ids.len()).unwrap_or(u32::MAX) },
    )
    .await?;
    let payload = serde_json::json!({ "id": ids.first(), "ids": ids }).to_string();
    insert_live_event_in(connection, "chat_deleted", None, None, &payload, now_ms).await
}
