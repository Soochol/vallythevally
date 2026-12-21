use super::super::live::LiveRecord;
use super::super::model::{ChatAuthorSanctionView, ChatMessageView, ChatReplyView};
use super::super::policy::{CHAT_COOLDOWN_MS, CHAT_REPLY_EXCERPT_MAX_CHARS, CHAT_RETENTION_MS, CHAT_SELF_DELETE_WINDOW_MS};
use super::level::{author_summary_of, load_author_level_summary_in, load_author_levels_batch};
use super::{
    CommunityWriteError, active_sanction_in, insert_live_event_in, is_muted, is_operator_key, parse_sanction_view_row, purge_expired_chat_in,
};
use crate::store::{Store, Verdict};
use contract::ticket::AccountId;
use sqlx::{QueryBuilder, Row, Sqlite};
use std::collections::{HashMap, HashSet};

const CHAT_SELECT_COLS: &str = "m.id, m.account_id, m.author_name_snapshot, m.body, m.hidden, m.vote_count, m.reply_to_id, m.created_at_ms";

pub(crate) struct CreatedChat {
    pub(crate) message: ChatMessageView,
    pub(crate) live_event: LiveRecord,
}

pub(crate) struct ChatVoteOutcome {
    pub(crate) voted: bool,
    pub(crate) vote_count: i64,
    pub(crate) live_event: LiveRecord,
}

struct ChatRow {
    id: i64,
    account_id: Option<String>,
    author_name_snapshot: String,
    body: String,
    hidden: bool,
    vote_count: i64,
    reply_to_id: Option<i64>,
    created_at_ms: i64,
}

struct ReplyTargetRow {
    account_id: Option<String>,
    author_name_snapshot: String,
    body: String,
    hidden: bool,
    deleted_at_ms: Option<i64>,
    created_at_ms: i64,
}

fn chat_row_from_sqlite(row: &sqlx::sqlite::SqliteRow) -> Result<ChatRow, sqlx::Error> {
    Ok(ChatRow {
        id: row.try_get("id")?,
        account_id: row.try_get("account_id")?,
        author_name_snapshot: row.try_get("author_name_snapshot")?,
        body: row.try_get("body")?,
        hidden: row.try_get::<i64, _>("hidden")? != 0,
        vote_count: row.try_get("vote_count")?,
        reply_to_id: row.try_get("reply_to_id")?,
        created_at_ms: row.try_get("created_at_ms")?,
    })
}

fn chat_reply_excerpt(body: &str) -> String {
    let collapsed = body.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(CHAT_REPLY_EXCERPT_MAX_CHARS).collect()
}

fn push_chat_visibility_filters(qb: &mut QueryBuilder<Sqlite>, cutoff_ms: i64, viewer_key: &str, viewer_is_operator: bool) {
    qb.push(" WHERE m.deleted_at_ms IS NULL AND m.created_at_ms > ");
    qb.push_bind(cutoff_ms);
    if !viewer_is_operator {
        qb.push(" AND m.hidden = 0 AND (m.account_id IS NULL OR NOT EXISTS (SELECT 1 FROM community_mutes mu WHERE mu.account_id = ");
        qb.push_bind(viewer_key.to_owned());
        qb.push(" AND mu.muted_account_id = m.account_id))");
    }
}

async fn project_chat_messages(
    store: &Store,
    rows: Vec<ChatRow>,
    viewer: AccountId,
    now_ms: i64,
    operators: &HashSet<AccountId>,
) -> Result<Vec<ChatMessageView>, sqlx::Error> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let cutoff_ms = now_ms - CHAT_RETENTION_MS;
    let viewer_key = viewer.to_base64url();
    let viewer_is_operator = operators.contains(&viewer);

    let mut vote_qb = QueryBuilder::<Sqlite>::new("SELECT chat_id FROM community_chat_votes WHERE account_id = ");
    vote_qb.push_bind(&viewer_key);
    vote_qb.push(" AND chat_id IN (");
    let mut sep = vote_qb.separated(", ");
    for row in &rows {
        sep.push_bind(row.id);
    }
    vote_qb.push(")");
    let mut voted_ids: HashSet<i64> = HashSet::new();
    for row in vote_qb.build().fetch_all(&store.readers).await? {
        voted_ids.insert(row.try_get("chat_id")?);
    }

    let reply_ids: Vec<i64> = rows
        .iter()
        .filter_map(|row| row.reply_to_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let mut reply_targets: HashMap<i64, ReplyTargetRow> = HashMap::new();
    if !reply_ids.is_empty() {
        let mut reply_qb = QueryBuilder::<Sqlite>::new(
            "SELECT id, account_id, author_name_snapshot, body, hidden, deleted_at_ms, created_at_ms FROM community_chat_messages WHERE id IN (",
        );
        let mut sep = reply_qb.separated(", ");
        for id in &reply_ids {
            sep.push_bind(*id);
        }
        reply_qb.push(")");
        for row in reply_qb.build().fetch_all(&store.readers).await? {
            let id: i64 = row.try_get("id")?;
            reply_targets.insert(
                id,
                ReplyTargetRow {
                    account_id: row.try_get("account_id")?,
                    author_name_snapshot: row.try_get("author_name_snapshot")?,
                    body: row.try_get("body")?,
                    hidden: row.try_get::<i64, _>("hidden")? != 0,
                    deleted_at_ms: row.try_get("deleted_at_ms")?,
                    created_at_ms: row.try_get("created_at_ms")?,
                },
            );
        }
    }

    let mut muted_reply_authors: HashSet<String> = HashSet::new();
    if !viewer_is_operator && !reply_targets.is_empty() {
        let reply_authors: Vec<String> = reply_targets
            .values()
            .filter_map(|target| target.account_id.clone())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        if !reply_authors.is_empty() {
            let mut mute_qb = QueryBuilder::<Sqlite>::new("SELECT muted_account_id FROM community_mutes WHERE account_id = ");
            mute_qb.push_bind(&viewer_key);
            mute_qb.push(" AND muted_account_id IN (");
            let mut sep = mute_qb.separated(", ");
            for author in &reply_authors {
                sep.push_bind(author);
            }
            mute_qb.push(")");
            for row in mute_qb.build().fetch_all(&store.readers).await? {
                muted_reply_authors.insert(row.try_get("muted_account_id")?);
            }
        }
    }

    let mut active_sanctions: HashMap<String, ChatAuthorSanctionView> = HashMap::new();
    if viewer_is_operator {
        let authors: Vec<String> = rows
            .iter()
            .filter_map(|row| row.account_id.clone())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        if !authors.is_empty() {
            let mut sanc_qb = QueryBuilder::<Sqlite>::new(
                "SELECT id, account_id, duration, expires_at_ms FROM community_sanctions WHERE lifted_at_ms IS NULL AND (expires_at_ms IS NULL OR expires_at_ms > ",
            );
            sanc_qb.push_bind(now_ms);
            sanc_qb.push(") AND account_id IN (");
            let mut sep = sanc_qb.separated(", ");
            for author in &authors {
                sep.push_bind(author);
            }
            sanc_qb.push(") ORDER BY created_at_ms DESC, rowid DESC");
            for row in sanc_qb.build().fetch_all(&store.readers).await? {
                let account_id: String = row.try_get("account_id")?;
                if active_sanctions.contains_key(&account_id) {
                    continue;
                }
                active_sanctions.insert(account_id, parse_sanction_view_row(&row)?);
            }
        }
    }

    let author_keys: Vec<String> = rows.iter().filter_map(|row| row.account_id.clone()).collect();
    let author_levels = load_author_levels_batch(store, &author_keys, operators).await?;

    Ok(rows
        .into_iter()
        .map(|row| {
            let author_is_operator = is_operator_key(operators, row.account_id.as_deref());
            let summary = author_summary_of(&author_levels, row.account_id.as_deref());
            let is_mine = row.account_id.as_deref() == Some(viewer_key.as_str());
            let voted = voted_ids.contains(&row.id);
            let reply_to = row.reply_to_id.map(|rid| match reply_targets.get(&rid) {
                Some(target)
                    if target.deleted_at_ms.is_none()
                        && target.created_at_ms > cutoff_ms
                        && (!target.hidden || viewer_is_operator)
                        && (viewer_is_operator
                            || target.account_id.as_deref().is_none_or(|acc| !muted_reply_authors.contains(acc))) =>
                {
                    ChatReplyView::Available {
                        id: rid,
                        author_name: target.author_name_snapshot.clone(),
                        excerpt: chat_reply_excerpt(&target.body),
                    }
                }
                _ => ChatReplyView::Unavailable { id: Some(rid) },
            });
            let author_sanction = if viewer_is_operator {
                row.account_id.as_deref().and_then(|acc| active_sanctions.get(acc).cloned())
            } else {
                None
            };
            ChatMessageView {
                id: row.id,
                account_id: row.account_id,
                author_name: row.author_name_snapshot,
                author_is_operator,
                author_level: summary.map(|item| item.level),
                author_attendance_days: summary.map(|item| item.attendance_days),
                is_mine,
                body: row.body,
                hidden: row.hidden,
                vote_count: row.vote_count,
                voted,
                reply_to,
                author_sanction,
                created_at_ms: row.created_at_ms,
            }
        })
        .collect())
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
    let mut qb = QueryBuilder::<Sqlite>::new("SELECT ");
    qb.push(CHAT_SELECT_COLS);
    qb.push(" FROM community_chat_messages m");
    push_chat_visibility_filters(&mut qb, cutoff_ms, &viewer_key, viewer_is_operator);
    if let Some(before_id) = before {
        qb.push(" AND m.id < ");
        qb.push_bind(before_id);
    }
    qb.push(" ORDER BY m.id DESC LIMIT ");
    qb.push_bind(i64::try_from(limit).unwrap_or(50));

    let mut rows = qb
        .build()
        .fetch_all(&store.readers)
        .await?
        .iter()
        .map(chat_row_from_sqlite)
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    rows.reverse();
    project_chat_messages(store, rows, viewer, now_ms, operators).await
}

pub(crate) async fn get_chat_message_for_viewer(
    store: &Store,
    chat_id: i64,
    viewer: AccountId,
    now_ms: i64,
    operators: &HashSet<AccountId>,
) -> Result<Option<ChatMessageView>, sqlx::Error> {
    let cutoff_ms = now_ms - CHAT_RETENTION_MS;
    let viewer_key = viewer.to_base64url();
    let viewer_is_operator = operators.contains(&viewer);
    let mut qb = QueryBuilder::<Sqlite>::new("SELECT ");
    qb.push(CHAT_SELECT_COLS);
    qb.push(" FROM community_chat_messages m");
    push_chat_visibility_filters(&mut qb, cutoff_ms, &viewer_key, viewer_is_operator);
    qb.push(" AND m.id = ");
    qb.push_bind(chat_id);

    let Some(row) = qb.build().fetch_optional(&store.readers).await? else {
        return Ok(None);
    };
    let chat_row = chat_row_from_sqlite(&row)?;
    let mut projected = project_chat_messages(store, vec![chat_row], viewer, now_ms, operators).await?;
    Ok(projected.pop())
}

pub(crate) async fn send_chat(
    store: &Store,
    author: AccountId,
    author_name: String,
    author_is_operator: bool,
    body: String,
    reply_to_id: Option<i64>,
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

                let reply_to = if let Some(target_id) = reply_to_id {
                    let target = sqlx::query(
                        "SELECT account_id, author_name_snapshot, body, hidden, deleted_at_ms, created_at_ms FROM community_chat_messages WHERE id = $1",
                    )
                    .bind(target_id)
                    .fetch_optional(&mut *connection)
                    .await?;
                    let Some(target) = target else {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                    };
                    let target_account: Option<String> = target.try_get("account_id")?;
                    let target_author_name: String = target.try_get("author_name_snapshot")?;
                    let target_body: String = target.try_get("body")?;
                    let hidden: i64 = target.try_get("hidden")?;
                    let deleted_at_ms: Option<i64> = target.try_get("deleted_at_ms")?;
                    let target_created_at_ms: i64 = target.try_get("created_at_ms")?;
                    if deleted_at_ms.is_some() || hidden != 0 || target_created_at_ms <= cutoff_ms {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                    }
                    if !author_is_operator
                        && let Some(target_acc) = target_account.as_deref()
                        && is_muted(&mut *connection, &author_key, target_acc).await?
                    {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                    }
                    Some(ChatReplyView::Available {
                        id: target_id,
                        author_name: target_author_name,
                        excerpt: chat_reply_excerpt(&target_body),
                    })
                } else {
                    None
                };

                let id: i64 = sqlx::query_scalar(
                    "INSERT INTO community_chat_messages (account_id, author_name_snapshot, body, hidden, deleted_at_ms, created_at_ms, reply_to_id, vote_count) VALUES ($1, $2, $3, 0, NULL, $4, $5, 0) RETURNING id",
                )
                .bind(&author_key)
                .bind(&author_name)
                .bind(&body)
                .bind(now_ms)
                .bind(reply_to_id)
                .fetch_one(&mut *connection)
                .await?;
                let payload = serde_json::json!({ "id": id }).to_string();
                let live_event = insert_live_event_in(connection, "chat", None, None, &payload, now_ms).await?;
                let summary = if author_is_operator {
                    None
                } else {
                    Some(load_author_level_summary_in(connection, author).await?)
                };
                let message = ChatMessageView {
                    id,
                    account_id: Some(author_key),
                    author_name,
                    author_is_operator,
                    author_level: summary.map(|item| item.level),
                    author_attendance_days: summary.map(|item| item.attendance_days),
                    is_mine: true,
                    body,
                    hidden: false,
                    vote_count: 0,
                    voted: false,
                    reply_to,
                    author_sanction: None,
                    created_at_ms: now_ms,
                };
                Ok(Verdict::Commit(Ok(CreatedChat { message, live_event })))
            })
        })
        .await?
}

pub(crate) async fn toggle_chat_vote(store: &Store, actor: AccountId, chat_id: i64, now_ms: i64) -> Result<ChatVoteOutcome, CommunityWriteError> {
    let actor_key = actor.to_base64url();
    let cutoff_ms = now_ms - CHAT_RETENTION_MS;
    store
        .synced(move |connection| {
            Box::pin(async move {
                let row: Option<(Option<String>, i64, Option<i64>, i64)> = sqlx::query_as(
                    "SELECT account_id, hidden, deleted_at_ms, created_at_ms FROM community_chat_messages WHERE id = $1",
                )
                .bind(chat_id)
                .fetch_optional(&mut *connection)
                .await?;
                let Some((owner, hidden, deleted_at_ms, created_at_ms)) = row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                if deleted_at_ms.is_some() || hidden != 0 || created_at_ms <= cutoff_ms {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                if owner.as_deref() == Some(actor_key.as_str()) {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("본인 메시지는 추천할 수 없습니다"))));
                }
                let removed = sqlx::query("DELETE FROM community_chat_votes WHERE chat_id = $1 AND account_id = $2")
                    .bind(chat_id)
                    .bind(&actor_key)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                let voted = if removed == 1 {
                    sqlx::query("UPDATE community_chat_messages SET vote_count = MAX(0, vote_count - 1) WHERE id = $1")
                        .bind(chat_id)
                        .execute(&mut *connection)
                        .await?;
                    false
                } else {
                    sqlx::query("INSERT INTO community_chat_votes (chat_id, account_id, created_at_ms) VALUES ($1, $2, $3)")
                        .bind(chat_id)
                        .bind(&actor_key)
                        .bind(now_ms)
                        .execute(&mut *connection)
                        .await?;
                    sqlx::query("UPDATE community_chat_messages SET vote_count = vote_count + 1 WHERE id = $1")
                        .bind(chat_id)
                        .execute(&mut *connection)
                        .await?;
                    true
                };
                let vote_count: i64 = sqlx::query_scalar("SELECT vote_count FROM community_chat_messages WHERE id = $1")
                    .bind(chat_id)
                    .fetch_one(&mut *connection)
                    .await?;
                let payload = serde_json::json!({ "id": chat_id, "voteCount": vote_count }).to_string();
                let live_event = insert_live_event_in(connection, "chat_voted", None, None, &payload, now_ms).await?;
                Ok(Verdict::Commit(Ok(ChatVoteOutcome { voted, vote_count, live_event })))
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
