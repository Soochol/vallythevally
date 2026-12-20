use super::super::live::LiveRecord;
use super::super::model::ChatMessageView;
use super::super::policy::{CHAT_COOLDOWN_MS, CHAT_RETENTION_MS, CHAT_SELF_DELETE_WINDOW_MS};
use super::{CommunityWriteError, active_sanction_in, insert_live_event_in, is_operator_key, purge_expired_chat_in};
use crate::store::{Store, Verdict, encode_error};
use contract::ticket::AccountId;
use sqlx::{QueryBuilder, Row, Sqlite};
use std::collections::HashSet;

pub(crate) struct CreatedChat {
    pub(crate) message: ChatMessageView,
    pub(crate) live_event: LiveRecord,
}

pub(crate) async fn list_chat(
    store: &Store,
    viewer: AccountId,
    limit: usize,
    before: Option<i64>,
    now_ms: i64,
    operators: &HashSet<AccountId>,
) -> Result<Vec<ChatMessageView>, sqlx::Error> {
    let cutoff_ms = now_ms - CHAT_RETENTION_MS;
    let viewer_key = viewer.to_base64url();
    let viewer_is_operator = operators.contains(&viewer);
    let mut qb = QueryBuilder::<Sqlite>::new(
        "SELECT m.id, m.account_id, m.author_name_snapshot, m.body, m.hidden, m.created_at_ms FROM community_chat_messages m WHERE m.deleted_at_ms IS NULL AND m.created_at_ms > ",
    );
    qb.push_bind(cutoff_ms);
    if !viewer_is_operator {
        qb.push(" AND m.hidden = 0 AND (m.account_id IS NULL OR NOT EXISTS (SELECT 1 FROM community_mutes mu WHERE mu.account_id = ");
        qb.push_bind(&viewer_key);
        qb.push(" AND mu.muted_account_id = m.account_id))");
    }
    if let Some(before_id) = before {
        qb.push(" AND m.id < ");
        qb.push_bind(before_id);
    }
    qb.push(" ORDER BY m.id DESC LIMIT ");
    qb.push_bind(i64::try_from(limit).unwrap_or(50));

    let mut messages = qb
        .build()
        .fetch_all(&store.readers)
        .await?
        .into_iter()
        .map(|row| {
            let account_id: Option<String> = row.try_get("account_id")?;
            let author_is_operator = is_operator_key(operators, account_id.as_deref());
            let is_mine = account_id.as_deref() == Some(viewer_key.as_str());
            Ok(ChatMessageView {
                id: row.try_get("id")?,
                account_id,
                author_name: row.try_get("author_name_snapshot")?,
                author_is_operator,
                is_mine,
                body: row.try_get("body")?,
                hidden: row.try_get::<i64, _>("hidden")? != 0,
                created_at_ms: row.try_get("created_at_ms")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    messages.reverse();
    Ok(messages)
}

pub(crate) async fn send_chat(
    store: &Store,
    author: AccountId,
    author_name: String,
    author_is_operator: bool,
    body: String,
    now_ms: i64,
) -> Result<CreatedChat, CommunityWriteError> {
    let author_key = author.to_base64url();
    let cutoff_ms = now_ms - CHAT_RETENTION_MS;
    store
        .synced(move |connection| {
            Box::pin(async move {
                if let Some(reason) = active_sanction_in(connection, &author_key, now_ms).await? {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Sanctioned(reason))));
                }
                let last_ms: Option<i64> = sqlx::query_scalar(
                    "SELECT MAX(created_at_ms) FROM community_chat_messages WHERE account_id = $1 AND deleted_at_ms IS NULL",
                )
                .bind(&author_key)
                .fetch_one(&mut *connection)
                .await?;
                if let Some(previous) = last_ms {
                    let elapsed = now_ms - previous;
                    if elapsed < CHAT_COOLDOWN_MS {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::Cooldown((CHAT_COOLDOWN_MS - elapsed).max(1)))));
                    }
                }
                purge_expired_chat_in(connection, cutoff_ms).await?;
                let id: i64 = sqlx::query_scalar(
                    "INSERT INTO community_chat_messages (account_id, author_name_snapshot, body, hidden, deleted_at_ms, created_at_ms) VALUES ($1, $2, $3, 0, NULL, $4) RETURNING id",
                )
                .bind(&author_key)
                .bind(&author_name)
                .bind(&body)
                .bind(now_ms)
                .fetch_one(&mut *connection)
                .await?;
                let live_view = ChatMessageView {
                    id,
                    account_id: Some(author_key.clone()),
                    author_name: author_name.clone(),
                    author_is_operator,
                    is_mine: false,
                    body: body.clone(),
                    hidden: false,
                    created_at_ms: now_ms,
                };
                let payload = serde_json::to_string(&live_view).map_err(encode_error)?;
                let live_event = insert_live_event_in(connection, "chat", None, None, &payload, now_ms).await?;
                let message = ChatMessageView { is_mine: true, ..live_view };
                Ok(Verdict::Commit(Ok(CreatedChat { message, live_event })))
            })
        })
        .await?
}

pub(crate) async fn delete_chat(store: &Store, actor: AccountId, is_operator: bool, chat_id: i64, now_ms: i64) -> Result<LiveRecord, CommunityWriteError> {
    let actor_key = actor.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let row: Option<(Option<String>, i64)> = sqlx::query_as(
                    "SELECT account_id, created_at_ms FROM community_chat_messages WHERE id = $1 AND deleted_at_ms IS NULL",
                )
                .bind(chat_id)
                .fetch_optional(&mut *connection)
                .await?;
                let Some((owner, created_at_ms)) = row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                if !is_operator {
                    if owner.as_deref() != Some(actor_key.as_str()) {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("본인 채팅만 삭제할 수 있습니다"))));
                    }
                    if now_ms - created_at_ms > CHAT_SELF_DELETE_WINDOW_MS {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("채팅 삭제 가능 시간(2분)이 지났습니다"))));
                    }
                }
                sqlx::query("UPDATE community_chat_messages SET deleted_at_ms = $1, hidden = 1 WHERE id = $2")
                    .bind(now_ms)
                    .bind(chat_id)
                    .execute(&mut *connection)
                    .await?;
                let payload = serde_json::json!({ "id": chat_id }).to_string();
                let live_event = insert_live_event_in(connection, "chat_deleted", None, None, &payload, now_ms).await?;
                Ok(Verdict::Commit(Ok(live_event)))
            })
        })
        .await?
}
