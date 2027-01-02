use super::super::live::LiveRecord;
use super::super::mention::render_mentions;
use super::super::model::{ChatAuthorSanctionView, ChatMentionView, ChatMessageView, ChatReplyView, PostImageView};
use super::super::policy::{CHAT_COOLDOWN_MS, CHAT_IMAGE_EXCERPT, CHAT_IMAGE_MAX_BYTES, CHAT_IMAGES_PER_DAY, CHAT_REPLY_EXCERPT_MAX_CHARS, CHAT_RETENTION_MS, CHAT_SELF_DELETE_WINDOW_MS};
use super::level::{DEFAULT_USER_DISPLAY_NAME, author_summary_of, load_author_levels_batch};
use super::chat_erase::erase_chats_in;
use super::chat_pause::{ChatPause, active_pause_in, pause_if_flooding_in};
use super::{
    CommunityWriteError, active_sanction_in, current_nickname_in, insert_live_event_in, is_muted, is_operator_key, parse_sanction_view_row, purge_expired_chat_in, resolve_public_names,
};
use crate::store::{Store, Verdict};
use contract::device::DeviceKeyFingerprint;
use contract::ticket::AccountId;
use sqlx::{QueryBuilder, Row, Sqlite, SqliteConnection};
use std::collections::{BTreeSet, HashMap, HashSet};

const DAY_MS: i64 = 86_400_000;
pub(super) const CHAT_SELECT_COLS: &str = "m.id, m.account_id, m.author_name_snapshot, m.body, m.hidden, m.vote_count, m.reply_to_id, m.image_id, m.created_at_ms";

pub(crate) struct CreatedChat {
    pub(crate) id: i64,
    pub(crate) live_event: LiveRecord,
}

pub(crate) struct OutgoingChat {
    pub(crate) body: String,
    pub(crate) mentions: Vec<ChatMentionView>,
    pub(crate) reply_to_id: Option<i64>,
    pub(crate) image_id: Option<String>,
}

pub(crate) struct ChatVoteOutcome {
    pub(crate) voted: bool,
    pub(crate) vote_count: i64,
    pub(crate) live_event: LiveRecord,
}

pub(super) struct ChatRow {
    pub(super) id: i64,
    pub(super) account_id: Option<String>,
    author_name_snapshot: String,
    body: String,
    hidden: bool,
    vote_count: i64,
    reply_to_id: Option<i64>,
    image_id: Option<String>,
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

pub(super) fn chat_row_from_sqlite(row: &sqlx::sqlite::SqliteRow) -> Result<ChatRow, sqlx::Error> {
    Ok(ChatRow {
        id: row.try_get("id")?,
        account_id: row.try_get("account_id")?,
        author_name_snapshot: row.try_get("author_name_snapshot")?,
        body: row.try_get("body")?,
        hidden: row.try_get::<i64, _>("hidden")? != 0,
        vote_count: row.try_get("vote_count")?,
        reply_to_id: row.try_get("reply_to_id")?,
        image_id: row.try_get("image_id")?,
        created_at_ms: row.try_get("created_at_ms")?,
    })
}

fn chat_reply_excerpt(body: &str) -> String {
    let collapsed = body.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return CHAT_IMAGE_EXCERPT.to_owned();
    }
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

pub(super) async fn render_chat_bodies(store: &Store, bodies: &[(i64, String)]) -> Result<HashMap<i64, (String, Vec<ChatMentionView>)>, sqlx::Error> {
    let mut stored: HashMap<i64, Vec<ChatMentionView>> = HashMap::new();
    if !bodies.is_empty() {
        let mut qb = QueryBuilder::<Sqlite>::new("SELECT chat_id, start, length, account_id FROM community_chat_mentions WHERE chat_id IN (");
        let mut sep = qb.separated(", ");
        for (id, _) in bodies {
            sep.push_bind(*id);
        }
        qb.push(") ORDER BY chat_id, start");
        for row in qb.build().fetch_all(&store.readers).await? {
            stored.entry(row.try_get("chat_id")?).or_default().push(ChatMentionView {
                start: usize::try_from(row.try_get::<i64, _>("start")?).unwrap_or(usize::MAX),
                length: usize::try_from(row.try_get::<i64, _>("length")?).unwrap_or(0),
                account_id: row.try_get("account_id")?,
            });
        }
    }
    let mentioned: Vec<String> = stored.values().flatten().filter_map(|mention| mention.account_id.clone()).collect::<HashSet<_>>().into_iter().collect();
    let names = resolve_public_names(store, &mentioned).await?;
    Ok(bodies
        .iter()
        .map(|(id, body)| (*id, render_mentions(body, stored.get(id).map_or(&[][..], Vec::as_slice), &names, DEFAULT_USER_DISPLAY_NAME)))
        .collect())
}

fn push_live_calls_of(qb: &mut QueryBuilder<Sqlite>, viewer_key: &str, cutoff_ms: i64) {
    qb.push("SELECT c.chat_id FROM community_chat_calls c JOIN community_chat_messages m ON m.id = c.chat_id WHERE m.deleted_at_ms IS NULL AND m.hidden = 0 AND m.created_at_ms > ");
    qb.push_bind(cutoff_ms);
    qb.push(" AND c.account_id = ");
    qb.push_bind(viewer_key.to_owned());
    qb.push(" AND (m.account_id IS NULL OR NOT EXISTS (SELECT 1 FROM community_mutes mu WHERE mu.account_id = c.account_id AND mu.muted_account_id = m.account_id))");
}

pub(crate) async fn list_unseen_calls(store: &Store, viewer: AccountId, now_ms: i64) -> Result<Vec<i64>, sqlx::Error> {
    let mut qb = QueryBuilder::<Sqlite>::new("");
    push_live_calls_of(&mut qb, &viewer.to_base64url(), now_ms - CHAT_RETENTION_MS);
    qb.push(" AND c.seen_at_ms IS NULL ORDER BY c.chat_id");
    qb.build_query_scalar().fetch_all(&store.readers).await
}

pub(crate) async fn mark_calls_seen(store: &Store, viewer: AccountId, ids: Vec<i64>, now_ms: i64) -> Result<Option<LiveRecord>, sqlx::Error> {
    let viewer_key = viewer.to_base64url();
    let requested = serde_json::json!(ids).to_string();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let mut seen: Vec<i64> = sqlx::query_scalar(
                    "UPDATE community_chat_calls SET seen_at_ms = $2 WHERE account_id = $1 AND seen_at_ms IS NULL AND chat_id IN (SELECT value FROM json_each($3)) RETURNING chat_id",
                )
                .bind(&viewer_key)
                .bind(now_ms)
                .bind(&requested)
                .fetch_all(&mut *connection)
                .await?;
                if seen.is_empty() {
                    return Ok(Verdict::Rollback(None));
                }
                seen.sort_unstable();
                let payload = serde_json::json!({ "ids": seen }).to_string();
                let live_event = insert_live_event_in(connection, "chat_calls_seen", Some(&viewer_key), None, &payload, now_ms).await?;
                Ok(Verdict::Commit(Some(live_event)))
            })
        })
        .await
}

async fn is_live_account_in(connection: &mut SqliteConnection, account_key: &str) -> Result<bool, sqlx::Error> {
    let Ok(account) = AccountId::from_base64url(account_key) else {
        return Ok(false);
    };
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM accounts a WHERE a.id = $1 AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = a.id))")
        .bind(account.as_bytes().as_slice())
        .fetch_one(connection)
        .await
}

async fn record_mentions_and_calls_in(
    connection: &mut SqliteConnection,
    chat_id: i64,
    author_key: &str,
    mentions: Vec<ChatMentionView>,
    reply_author: Option<String>,
) -> Result<(), sqlx::Error> {
    let mut called = BTreeSet::new();
    if let Some(account) = reply_author
        && is_live_account_in(connection, &account).await?
    {
        called.insert(account);
    }
    for mention in mentions {
        let account = match mention.account_id {
            Some(account) if is_live_account_in(connection, &account).await? => Some(account),
            _ => None,
        };
        sqlx::query("INSERT INTO community_chat_mentions (chat_id, start, length, account_id) VALUES ($1, $2, $3, $4)")
            .bind(chat_id)
            .bind(i64::try_from(mention.start).unwrap_or(i64::MAX))
            .bind(i64::try_from(mention.length).unwrap_or(i64::MAX))
            .bind(&account)
            .execute(&mut *connection)
            .await?;
        called.extend(account);
    }
    called.remove(author_key);
    for account in called {
        sqlx::query("INSERT INTO community_chat_calls (account_id, chat_id, seen_at_ms) VALUES ($1, $2, NULL)")
            .bind(account)
            .bind(chat_id)
            .execute(&mut *connection)
            .await?;
    }
    Ok(())
}

async fn load_chat_images(store: &Store, rows: &[ChatRow]) -> Result<HashMap<String, PostImageView>, sqlx::Error> {
    let image_ids: Vec<&String> = rows.iter().filter_map(|row| row.image_id.as_ref()).collect();
    if image_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut qb = QueryBuilder::<Sqlite>::new("SELECT id, mime, width, height FROM community_images WHERE id IN (");
    let mut sep = qb.separated(", ");
    for image_id in image_ids {
        sep.push_bind(image_id);
    }
    qb.push(")");
    qb.build()
        .fetch_all(&store.readers)
        .await?
        .iter()
        .map(|row| {
            let id: String = row.try_get("id")?;
            let view = PostImageView {
                url: format!("/v1/community/images/{id}"),
                id: id.clone(),
                mime: row.try_get("mime")?,
                width: row.try_get("width")?,
                height: row.try_get("height")?,
            };
            Ok((id, view))
        })
        .collect()
}

async fn check_chat_image_in(connection: &mut SqliteConnection, author_key: &str, image_id: &str, now_ms: i64) -> Result<Option<CommunityWriteError>, sqlx::Error> {
    let found: Option<(Option<String>, i64)> = sqlx::query_as("SELECT owner_account, length(bytes) FROM community_images WHERE id = $1")
        .bind(image_id)
        .fetch_optional(&mut *connection)
        .await?;
    let Some((owner, size)) = found else {
        return Ok(Some(CommunityWriteError::Invalid("첨부할 이미지를 찾을 수 없습니다")));
    };
    if owner.as_deref() != Some(author_key) {
        return Ok(Some(CommunityWriteError::Forbidden("본인이 올린 이미지만 첨부할 수 있습니다")));
    }
    if size > CHAT_IMAGE_MAX_BYTES {
        return Ok(Some(CommunityWriteError::Invalid("채팅 이미지는 2MiB 이하여야 합니다")));
    }
    let in_use: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM community_chat_messages WHERE image_id = $1) OR EXISTS(SELECT 1 FROM community_post_images WHERE image_id = $1)",
    )
    .bind(image_id)
    .fetch_one(&mut *connection)
    .await?;
    if in_use {
        return Ok(Some(CommunityWriteError::Invalid("이미 올린 이미지입니다")));
    }
    let sent_today: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_messages WHERE account_id = $1 AND created_at_ms > $2 AND has_image = 1")
        .bind(author_key)
        .bind(now_ms - DAY_MS)
        .fetch_one(&mut *connection)
        .await?;
    if sent_today >= CHAT_IMAGES_PER_DAY {
        return Ok(Some(CommunityWriteError::Invalid("채팅 이미지는 하루 30장까지 보낼 수 있습니다")));
    }
    Ok(None)
}

pub(super) async fn project_chat_messages(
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

    let images = load_chat_images(store, &rows).await?;

    let bodies: Vec<(i64, String)> = rows
        .iter()
        .map(|row| (row.id, row.body.clone()))
        .chain(reply_targets.iter().map(|(id, target)| (*id, target.body.clone())))
        .collect();
    let rendered = render_chat_bodies(store, &bodies).await?;

    let mut call_qb = QueryBuilder::<Sqlite>::new("");
    push_live_calls_of(&mut call_qb, &viewer_key, cutoff_ms);
    call_qb.push(" AND c.chat_id IN (");
    let mut sep = call_qb.separated(", ");
    for row in &rows {
        sep.push_bind(row.id);
    }
    call_qb.push(")");
    let calling_ids: HashSet<i64> = call_qb.build_query_scalar().fetch_all(&store.readers).await?.into_iter().collect();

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
                        excerpt: chat_reply_excerpt(rendered.get(&rid).map_or(target.body.as_str(), |(body, _)| body)),
                    }
                }
                _ => ChatReplyView::Unavailable { id: Some(rid) },
            });
            let author_sanction = if viewer_is_operator {
                row.account_id.as_deref().and_then(|acc| active_sanctions.get(acc).cloned())
            } else {
                None
            };
            let (body, mentions) = rendered.get(&row.id).cloned().unwrap_or((row.body, Vec::new()));
            ChatMessageView {
                id: row.id,
                account_id: row.account_id,
                author_name: row.author_name_snapshot,
                author_is_operator,
                author_level: summary.map(|item| item.level),
                author_attendance_days: summary.map(|item| item.attendance_days),
                is_mine,
                body,
                image: row.image_id.and_then(|image_id| images.get(&image_id).cloned()),
                mentions,
                calls_me: calling_ids.contains(&row.id),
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
    outgoing: OutgoingChat,
    now_ms: i64,
) -> Result<CreatedChat, CommunityWriteError> {
    let OutgoingChat { body, mentions, reply_to_id, image_id } = outgoing;
    let author_key = author.to_base64url();
    let cutoff_ms = now_ms - CHAT_RETENTION_MS;
    store
        .synced(move |connection| {
            Box::pin(async move {
                if let Some(reason) = active_sanction_in(connection, &author_key, now_ms).await? {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Sanctioned(reason))));
                }
                if !author_is_operator && let Some(ChatPause { reason, until_ms }) = active_pause_in(connection, &author_key, now_ms).await? {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::ChatPaused { reason, until_ms })));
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

                let reply_author = if let Some(target_id) = reply_to_id {
                    let target: Option<(Option<String>, i64, Option<i64>, i64)> = sqlx::query_as(
                        "SELECT account_id, hidden, deleted_at_ms, created_at_ms FROM community_chat_messages WHERE id = $1",
                    )
                    .bind(target_id)
                    .fetch_optional(&mut *connection)
                    .await?;
                    let Some((target_account, hidden, deleted_at_ms, target_created_at_ms)) = target else {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                    };
                    if deleted_at_ms.is_some() || hidden != 0 || target_created_at_ms <= cutoff_ms {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                    }
                    if !author_is_operator
                        && let Some(target_acc) = target_account.as_deref()
                        && is_muted(&mut *connection, &author_key, target_acc).await?
                    {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                    }
                    target_account
                } else {
                    None
                };

                if let Some(image_id) = image_id.as_deref()
                    && let Some(refusal) = check_chat_image_in(connection, &author_key, image_id, now_ms).await?
                {
                    return Ok(Verdict::Rollback(Err(refusal)));
                }

                if !author_is_operator && let Some(ChatPause { reason, until_ms }) = pause_if_flooding_in(connection, &author_key, &body, now_ms).await? {
                    return Ok(Verdict::Commit(Err(CommunityWriteError::ChatPaused { reason, until_ms })));
                }

                let author_name = current_nickname_in(connection, author, author_name).await?;
                let id: i64 = sqlx::query_scalar(
                    "INSERT INTO community_chat_messages (account_id, author_name_snapshot, body, hidden, deleted_at_ms, created_at_ms, reply_to_id, vote_count, image_id, has_image) VALUES ($1, $2, $3, 0, NULL, $4, $5, 0, $6, $6 IS NOT NULL) RETURNING id",
                )
                .bind(&author_key)
                .bind(&author_name)
                .bind(&body)
                .bind(now_ms)
                .bind(reply_to_id)
                .bind(&image_id)
                .fetch_one(&mut *connection)
                .await?;
                record_mentions_and_calls_in(connection, id, &author_key, mentions, reply_author).await?;
                let payload = serde_json::json!({ "id": id }).to_string();
                let live_event = insert_live_event_in(connection, "chat", None, None, &payload, now_ms).await?;
                Ok(Verdict::Commit(Ok(CreatedChat { id, live_event })))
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

pub(crate) async fn delete_chat(store: &Store, actor: AccountId, is_operator: bool, device_key: Option<DeviceKeyFingerprint>, chat_id: i64, now_ms: i64) -> Result<LiveRecord, CommunityWriteError> {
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
                if is_operator {
                    let live_event = erase_chats_in(connection, actor, device_key, "messages", &[chat_id], now_ms).await?;
                    return Ok(Verdict::Commit(Ok(live_event)));
                }
                if owner.as_deref() != Some(actor_key.as_str()) {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("본인 채팅만 삭제할 수 있습니다"))));
                }
                if now_ms - created_at_ms > CHAT_SELF_DELETE_WINDOW_MS {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("채팅 삭제 가능 시간(2분)이 지났습니다"))));
                }
                sqlx::query("UPDATE community_chat_messages SET deleted_at_ms = $1, hidden = 1 WHERE id = $2")
                    .bind(now_ms)
                    .bind(chat_id)
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("DELETE FROM community_images WHERE id = (SELECT image_id FROM community_chat_messages WHERE id = $1)")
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
