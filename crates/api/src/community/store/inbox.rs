use super::super::live::LiveRecord;
use super::super::model::{BroadcastSeverity, BroadcastView, InboxItemView};
use super::{CommunityWriteError, broadcast_from_row, insert_live_event_in};
use crate::store::{Store, Verdict};
use contract::ticket::AccountId;
use sqlx::{QueryBuilder, Row, Sqlite};

const INBOX_READ_BATCH_SIZE: usize = 500;

pub(crate) struct InboxPage {
    pub(crate) broadcasts: Vec<BroadcastView>,
    pub(crate) important_banner: Option<BroadcastView>,
    pub(crate) notifications: Vec<InboxItemView>,
    pub(crate) unread_count: i64,
}

pub(crate) async fn get_inbox(store: &Store, account: AccountId, now_ms: i64) -> Result<InboxPage, sqlx::Error> {
    let account_key = account.to_base64url();
    let broadcast_rows = sqlx::query(
        "SELECT b.id, b.kind, b.severity, b.title, b.body, b.notice_post_id, b.visible_until_ms, b.created_by, b.created_at_ms, b.retracted_at_ms, b.retracted_by, (d.broadcast_id IS NOT NULL) AS dismissed, (r.broadcast_id IS NOT NULL) AS is_read FROM community_broadcasts b LEFT JOIN community_broadcast_dismissals d ON d.broadcast_id = b.id AND d.account_id = $1 LEFT JOIN community_broadcast_reads r ON r.broadcast_id = b.id AND r.account_id = $1 WHERE b.retracted_at_ms IS NULL AND b.visible_until_ms > $2 ORDER BY b.created_at_ms DESC, b.rowid DESC LIMIT 50",
    )
    .bind(&account_key)
    .bind(now_ms)
    .fetch_all(&store.readers)
    .await?;

    let mut broadcasts = Vec::with_capacity(broadcast_rows.len());
    let mut unread_broadcasts = 0i64;
    let mut important_banner = None;
    for row in &broadcast_rows {
        let dismissed = row.try_get::<i64, _>("dismissed")? != 0;
        let read = row.try_get::<i64, _>("is_read")? != 0;
        let view = broadcast_from_row(row, dismissed, read)?;
        if !read {
            unread_broadcasts += 1;
        }
        if important_banner.is_none() && view.severity == BroadcastSeverity::Important && !dismissed {
            important_banner = Some(view.clone());
        }
        broadcasts.push(view);
    }

    let notif_rows = sqlx::query(
        "SELECT id, kind, title, body, ref_id, read_at_ms, created_at_ms FROM community_inbox_items WHERE account_id = $1 ORDER BY created_at_ms DESC, rowid DESC LIMIT 100",
    )
    .bind(&account_key)
    .fetch_all(&store.readers)
    .await?;
    let notifications = notif_rows
        .into_iter()
        .map(|row| {
            Ok(InboxItemView {
                id: row.try_get("id")?,
                kind: row.try_get("kind")?,
                title: row.try_get("title")?,
                body: row.try_get("body")?,
                ref_id: row.try_get("ref_id")?,
                read_at_ms: row.try_get("read_at_ms")?,
                created_at_ms: row.try_get("created_at_ms")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;

    let unread_items: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_inbox_items WHERE account_id = $1 AND read_at_ms IS NULL")
        .bind(&account_key)
        .fetch_one(&store.readers)
        .await?;

    Ok(InboxPage { broadcasts, important_banner, notifications, unread_count: unread_broadcasts + unread_items })
}

pub(crate) async fn mark_inbox_read(
    store: &Store,
    account: AccountId,
    ids: Vec<String>,
    broadcast_ids: Vec<String>,
    all: bool,
    now_ms: i64,
) -> Result<(), sqlx::Error> {
    let account_key = account.to_base64url();
    let mark_all = all || (ids.is_empty() && broadcast_ids.is_empty());
    store
        .synced(move |connection| {
            Box::pin(async move {
                if mark_all {
                    sqlx::query("UPDATE community_inbox_items SET read_at_ms = $2 WHERE account_id = $1 AND read_at_ms IS NULL")
                        .bind(&account_key)
                        .bind(now_ms)
                        .execute(&mut *connection)
                        .await?;
                    sqlx::query(
                        "INSERT INTO community_broadcast_reads (broadcast_id, account_id, read_at_ms) SELECT id, $1, $2 FROM community_broadcasts WHERE retracted_at_ms IS NULL AND visible_until_ms > $2 ON CONFLICT DO NOTHING",
                    )
                    .bind(&account_key)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                } else {
                    for chunk in ids.chunks(INBOX_READ_BATCH_SIZE) {
                        let mut qb = QueryBuilder::<Sqlite>::new("UPDATE community_inbox_items SET read_at_ms = ");
                        qb.push_bind(now_ms);
                        qb.push(" WHERE account_id = ");
                        qb.push_bind(&account_key);
                        qb.push(" AND read_at_ms IS NULL AND id IN (");
                        let mut sep = qb.separated(", ");
                        for id in chunk {
                            sep.push_bind(id);
                        }
                        qb.push(")");
                        qb.build().execute(&mut *connection).await?;
                    }
                    for chunk in broadcast_ids.chunks(INBOX_READ_BATCH_SIZE) {
                        let mut qb = QueryBuilder::<Sqlite>::new(
                            "INSERT INTO community_broadcast_reads (broadcast_id, account_id, read_at_ms) SELECT id, ",
                        );
                        qb.push_bind(&account_key);
                        qb.push(", ");
                        qb.push_bind(now_ms);
                        qb.push(" FROM community_broadcasts WHERE id IN (");
                        let mut sep = qb.separated(", ");
                        for broadcast_id in chunk {
                            sep.push_bind(broadcast_id);
                        }
                        qb.push(") ON CONFLICT DO NOTHING");
                        qb.build().execute(&mut *connection).await?;
                    }
                }
                Ok(Verdict::Commit(()))
            })
        })
        .await
}

pub(crate) async fn dismiss_broadcast(store: &Store, account: AccountId, broadcast_id: String, now_ms: i64) -> Result<LiveRecord, CommunityWriteError> {
    let account_key = account.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM community_broadcasts WHERE id = $1)")
                    .bind(&broadcast_id)
                    .fetch_one(&mut *connection)
                    .await?;
                if !exists {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                sqlx::query("INSERT INTO community_broadcast_dismissals (broadcast_id, account_id, dismissed_at_ms) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
                    .bind(&broadcast_id)
                    .bind(&account_key)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("INSERT INTO community_broadcast_reads (broadcast_id, account_id, read_at_ms) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
                    .bind(&broadcast_id)
                    .bind(&account_key)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                let payload = serde_json::json!({ "broadcastId": broadcast_id }).to_string();
                let live_event = insert_live_event_in(connection, "broadcast_dismissed", Some(&account_key), None, &payload, now_ms).await?;
                Ok(Verdict::Commit(Ok(live_event)))
            })
        })
        .await?
}

pub(crate) async fn live_events_after(
    store: &Store,
    account: AccountId,
    after_id: i64,
    focused_symbol: Option<&str>,
    limit: i64,
) -> Result<Vec<LiveRecord>, sqlx::Error> {
    let account_key = account.to_base64url();
    let rows = sqlx::query(
        "SELECT id, kind, target_account, symbol, payload FROM community_live_events WHERE id > $1 AND (target_account IS NULL OR target_account = $2) AND (kind != 'symbol_note' OR symbol IS NULL OR ($3 IS NOT NULL AND symbol = $3)) ORDER BY id ASC LIMIT $4",
    )
    .bind(after_id)
    .bind(&account_key)
    .bind(focused_symbol)
    .bind(limit)
    .fetch_all(&store.readers)
    .await?;
    rows.into_iter()
        .map(|row| {
            Ok(LiveRecord {
                id: row.try_get("id")?,
                kind: row.try_get("kind")?,
                target_account: row.try_get("target_account")?,
                symbol: row.try_get("symbol")?,
                payload: row.try_get("payload")?,
            })
        })
        .collect()
}
