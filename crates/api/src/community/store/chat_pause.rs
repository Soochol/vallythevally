use super::super::flood::{FLOOD_WINDOW_MS, PAUSE_MEMORY_MS, SentChat, detect_flood, pause_length_ms};
use super::super::model::{ChatPauseReason, ChatPauseView};
use super::{CommunityWriteError, new_id, resolve_public_names};
use crate::store::{Store, Verdict};
use sqlx::{Row, SqliteConnection};

const LISTED_PAUSES: i64 = 200;

pub(super) struct ChatPause {
    pub(super) reason: ChatPauseReason,
    pub(super) until_ms: i64,
}

fn parse_reason(text: &str) -> Result<ChatPauseReason, sqlx::Error> {
    ChatPauseReason::parse(text).ok_or_else(|| sqlx::Error::Decode(format!("unknown chat pause reason {text}").into()))
}

pub(super) async fn active_pause_in(connection: &mut SqliteConnection, account_key: &str, now_ms: i64) -> Result<Option<ChatPause>, sqlx::Error> {
    let row: Option<(String, i64)> = sqlx::query_as(
        "SELECT reason, until_ms FROM community_chat_pauses WHERE account_id = $1 AND lifted_at_ms IS NULL AND until_ms > $2 ORDER BY until_ms DESC LIMIT 1",
    )
    .bind(account_key)
    .bind(now_ms)
    .fetch_optional(&mut *connection)
    .await?;
    row.map(|(reason, until_ms)| Ok(ChatPause { reason: parse_reason(&reason)?, until_ms })).transpose()
}

pub(super) async fn pause_if_flooding_in(connection: &mut SqliteConnection, account_key: &str, body: &str, now_ms: i64) -> Result<Option<ChatPause>, sqlx::Error> {
    let recent: Vec<SentChat> = sqlx::query_as::<_, (String, i64)>(
        "SELECT body, created_at_ms FROM community_chat_messages WHERE account_id = $1 AND created_at_ms > $2 AND created_at_ms >= COALESCE((SELECT MAX(lifted_at_ms) FROM community_chat_pauses WHERE account_id = $1), 0)",
    )
    .bind(account_key)
    .bind(now_ms - FLOOD_WINDOW_MS)
    .fetch_all(&mut *connection)
    .await?
    .into_iter()
    .map(|(body, created_at_ms)| SentChat { body, created_at_ms })
    .collect();
    let Some(reason) = detect_flood(body, &recent, now_ms) else {
        return Ok(None);
    };
    let earlier: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_chat_pauses WHERE account_id = $1 AND lifted_at_ms IS NULL AND started_at_ms > $2")
        .bind(account_key)
        .bind(now_ms - PAUSE_MEMORY_MS)
        .fetch_one(&mut *connection)
        .await?;
    let step = earlier + 1;
    let until_ms = now_ms + pause_length_ms(step);
    sqlx::query("INSERT INTO community_chat_pauses (id, account_id, reason, step, started_at_ms, until_ms, lifted_at_ms) VALUES ($1, $2, $3, $4, $5, $6, NULL)")
        .bind(new_id("cps"))
        .bind(account_key)
        .bind(reason.as_str())
        .bind(step)
        .bind(now_ms)
        .bind(until_ms)
        .execute(&mut *connection)
        .await?;
    Ok(Some(ChatPause { reason, until_ms }))
}

pub(crate) async fn list_chat_pauses(store: &Store, now_ms: i64) -> Result<Vec<ChatPauseView>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, account_id, reason, step, started_at_ms, until_ms, lifted_at_ms FROM community_chat_pauses ORDER BY started_at_ms DESC, rowid DESC LIMIT $1",
    )
    .bind(LISTED_PAUSES)
    .fetch_all(&store.readers)
    .await?;
    let accounts = rows.iter().map(|row| row.try_get("account_id")).collect::<Result<Vec<String>, sqlx::Error>>()?;
    let names = resolve_public_names(store, &accounts).await?;
    rows.iter()
        .zip(accounts)
        .map(|(row, account_id)| {
            let until_ms: i64 = row.try_get("until_ms")?;
            let lifted_at_ms: Option<i64> = row.try_get("lifted_at_ms")?;
            Ok(ChatPauseView {
                id: row.try_get("id")?,
                author_name: names.get(&account_id).cloned(),
                account_id,
                reason: parse_reason(row.try_get("reason")?)?,
                step: row.try_get("step")?,
                started_at_ms: row.try_get("started_at_ms")?,
                until_ms,
                lifted_at_ms,
                active: lifted_at_ms.is_none() && until_ms > now_ms,
            })
        })
        .collect()
}

pub(crate) async fn lift_chat_pause(store: &Store, pause_id: String, now_ms: i64) -> Result<(), CommunityWriteError> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let lifted = sqlx::query("UPDATE community_chat_pauses SET lifted_at_ms = $2 WHERE id = $1 AND lifted_at_ms IS NULL AND until_ms > $2")
                    .bind(&pause_id)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                if lifted == 0 {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                Ok(Verdict::Commit(Ok(())))
            })
        })
        .await?
}
