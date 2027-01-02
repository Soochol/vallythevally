use super::super::live::LiveRecord;
use super::super::model::{
    BroadcastKind, BroadcastSeverity, BroadcastView, InboxItemView, MutedAccountView, ReportItemView, ReportTargetKind, SanctionDuration, SanctionView, SymbolSpikeView,
};
use super::super::policy::{PINNED_NOTICE_LIMIT, REPORT_AUTO_FOLD_THRESHOLD};
use super::chat::render_chat_bodies;
use super::level::{author_level_of, load_author_levels_batch};
use super::{CommunityWriteError, broadcast_from_row, current_nickname_in, insert_live_event_in, new_id, resolve_public_names};
use crate::store::{Store, Verdict, append_audit_in, encode_error};
use contract::audit::AuditEvent;
use contract::device::DeviceKeyFingerprint;
use contract::ticket::AccountId;
use sqlx::{Row, SqliteConnection};
use std::collections::HashSet;

const UNKNOWN_MUTED_DISPLAY_NAME: &str = "알 수 없는 사용자";

const REPORT_SPIKE_WINDOW_MS: i64 = 3_600_000;
const REPORT_SPIKE_MIN_POSTS: i64 = 3;

#[derive(PartialEq, Eq)]
enum ReportTarget {
    Reviewed,
    Unknown,
}

pub(crate) struct CreatedReport {
    pub(crate) id: String,
    pub(crate) report_count: i64,
    pub(crate) folded: bool,
}

pub(crate) struct CreatedBroadcast {
    pub(crate) broadcast: BroadcastView,
    pub(crate) live_event: LiveRecord,
}

pub(crate) struct PickOutcome {
    pub(crate) editor_pick: bool,
    pub(crate) live_event: Option<LiveRecord>,
}

pub(crate) struct HideOutcome {
    pub(crate) hidden: bool,
    pub(crate) hidden_reason: Option<String>,
}

pub(crate) async fn create_report(
    store: &Store,
    reporter: AccountId,
    target_kind: ReportTargetKind,
    target_id: String,
    reason: String,
    now_ms: i64,
) -> Result<CreatedReport, CommunityWriteError> {
    let report_id = new_id("rpt");
    let reporter_key = reporter.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let author: (Option<String>, String) = match target_kind {
                    ReportTargetKind::Post => {
                        let post: Option<(String, i64, Option<String>, String)> = sqlx::query_as("SELECT kind, hidden, author_account, author_name_snapshot FROM community_posts WHERE id = $1")
                            .bind(&target_id)
                            .fetch_optional(&mut *connection)
                            .await?;
                        let Some((kind, hidden, account, name)) = post else {
                            return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                        };
                        if kind == "notice" {
                            return Ok(Verdict::Rollback(Err(CommunityWriteError::Invalid("공지 글은 신고할 수 없습니다"))));
                        }
                        if hidden != 0 {
                            return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                        }
                        (account, name)
                    }
                    ReportTargetKind::Comment => {
                        let comment: Option<(Option<String>, String)> = sqlx::query_as("SELECT author_account, author_name_snapshot FROM community_comments WHERE id = $1")
                            .bind(&target_id)
                            .fetch_optional(&mut *connection)
                            .await?;
                        let Some(author) = comment else {
                            return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                        };
                        author
                    }
                    ReportTargetKind::Chat => {
                        let Ok(chat_id) = target_id.parse::<i64>() else {
                            return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                        };
                        let chat: Option<(Option<String>, String)> = sqlx::query_as("SELECT account_id, author_name_snapshot FROM community_chat_messages WHERE id = $1 AND deleted_at_ms IS NULL")
                            .bind(chat_id)
                            .fetch_optional(&mut *connection)
                            .await?;
                        let Some(author) = chat else {
                            return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                        };
                        author
                    }
                };
                let inserted = sqlx::query(
                    "INSERT INTO community_reports (id, target_kind, target_id, reporter_account, reason, status, created_at_ms, reviewed_by, reviewed_at_ms, target_author_account, target_author_name) VALUES ($1, $2, $3, $4, $5, 'open', $6, NULL, NULL, $7, $8) ON CONFLICT (target_kind, target_id, reporter_account) DO NOTHING",
                )
                .bind(&report_id)
                .bind(target_kind.as_str())
                .bind(&target_id)
                .bind(&reporter_key)
                .bind(&reason)
                .bind(now_ms)
                .bind(&author.0)
                .bind(&author.1)
                .execute(&mut *connection)
                .await?
                .rows_affected();
                if inserted == 0 {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Conflict("already_reported", "이미 신고한 대상입니다"))));
                }
                let (report_count, folded) = if target_kind == ReportTargetKind::Post {
                    sqlx::query("UPDATE community_posts SET report_count = report_count + 1 WHERE id = $1")
                        .bind(&target_id)
                        .execute(&mut *connection)
                        .await?;
                    sqlx::query(
                        "UPDATE community_posts SET auto_folded = 1 WHERE id = $1 AND report_count >= $2 AND report_reviewed_at_ms IS NULL AND kind != 'notice' AND hidden = 0",
                    )
                    .bind(&target_id)
                    .bind(REPORT_AUTO_FOLD_THRESHOLD)
                    .execute(&mut *connection)
                    .await?;
                    let (count, folded_int): (i64, i64) =
                        sqlx::query_as("SELECT report_count, auto_folded FROM community_posts WHERE id = $1")
                            .bind(&target_id)
                            .fetch_one(&mut *connection)
                            .await?;
                    (count, folded_int != 0)
                } else {
                    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_reports WHERE target_kind = $1 AND target_id = $2")
                        .bind(target_kind.as_str())
                        .bind(&target_id)
                        .fetch_one(&mut *connection)
                        .await?;
                    (count, false)
                };
                Ok(Verdict::Commit(Ok(CreatedReport { id: report_id, report_count, folded })))
            })
        })
        .await?
}

pub(crate) async fn list_mutes(
    store: &Store,
    account: AccountId,
    operators: &HashSet<AccountId>,
) -> Result<Vec<MutedAccountView>, sqlx::Error> {
    let account_key = account.to_base64url();
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT muted_account_id, created_at_ms FROM community_mutes WHERE account_id = $1 ORDER BY created_at_ms DESC, rowid DESC",
    )
    .bind(&account_key)
    .fetch_all(&store.readers)
    .await?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let muted_keys: Vec<String> = rows.iter().map(|(key, _)| key.clone()).collect();
    let names = resolve_public_names(store, &muted_keys).await?;
    let levels = load_author_levels_batch(store, &muted_keys, operators).await?;

    let mut out = Vec::with_capacity(rows.len());
    for (muted_key, created_at_ms) in rows {
        let display_name = names.get(&muted_key).cloned().unwrap_or_else(|| UNKNOWN_MUTED_DISPLAY_NAME.to_owned());
        let level = author_level_of(&levels, Some(muted_key.as_str()));
        out.push(MutedAccountView { account_id: muted_key, display_name, level, created_at_ms });
    }
    Ok(out)
}

pub(crate) async fn add_mute(store: &Store, account: AccountId, muted_account: String, now_ms: i64) -> Result<(), sqlx::Error> {
    let account_key = account.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO community_mutes (account_id, muted_account_id, created_at_ms) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
                    .bind(&account_key)
                    .bind(&muted_account)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
}

pub(crate) async fn remove_mute(store: &Store, account: AccountId, muted_account: String) -> Result<(), sqlx::Error> {
    let account_key = account.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query("DELETE FROM community_mutes WHERE account_id = $1 AND muted_account_id = $2")
                    .bind(&account_key)
                    .bind(&muted_account)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await
}

pub(crate) async fn list_ops_broadcasts(store: &Store) -> Result<Vec<BroadcastView>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, kind, severity, title, body, notice_post_id, visible_until_ms, created_by, created_at_ms, retracted_at_ms, retracted_by FROM community_broadcasts ORDER BY created_at_ms DESC, rowid DESC LIMIT 100",
    )
    .fetch_all(&store.readers)
    .await?;
    rows.iter().map(|row| broadcast_from_row(row, false, false)).collect()
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn create_broadcast(
    store: &Store,
    operator: AccountId,
    operator_name: String,
    device_key: Option<DeviceKeyFingerprint>,
    kind: BroadcastKind,
    severity: BroadcastSeverity,
    title: String,
    body: String,
    visible_until_ms: i64,
    now_ms: i64,
) -> Result<CreatedBroadcast, sqlx::Error> {
    let broadcast_id = new_id("brc");
    let operator_key = operator.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let notice_post_id = if kind.creates_notice_post() {
                    let operator_name = current_nickname_in(connection, operator, operator_name).await?;
                    let post_id = new_id("ntc");
                    sqlx::query(
                        "INSERT INTO community_posts (id, kind, category, title, body, author_account, author_name_snapshot, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, report_reviewed_at_ms, vote_count, comment_count, report_count, created_at_ms, updated_at_ms) VALUES ($1, 'notice', 'notice', $2, $3, $4, $5, 1, 0, 0, NULL, 0, NULL, 0, 0, 0, $6, $6)",
                    )
                    .bind(&post_id)
                    .bind(&title)
                    .bind(&body)
                    .bind(&operator_key)
                    .bind(&operator_name)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                    sqlx::query(
                        "UPDATE community_posts SET pinned_notice = 0 WHERE kind = 'notice' AND pinned_notice = 1 AND hidden = 0 AND id NOT IN (SELECT id FROM community_posts WHERE kind = 'notice' AND pinned_notice = 1 AND hidden = 0 ORDER BY created_at_ms DESC, rowid DESC LIMIT $1)",
                    )
                    .bind(PINNED_NOTICE_LIMIT)
                    .execute(&mut *connection)
                    .await?;
                    Some(post_id)
                } else {
                    None
                };
                sqlx::query(
                    "INSERT INTO community_broadcasts (id, kind, severity, title, body, notice_post_id, visible_until_ms, created_by, created_at_ms, retracted_at_ms, retracted_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, NULL)",
                )
                .bind(&broadcast_id)
                .bind(kind.as_str())
                .bind(severity.as_str())
                .bind(&title)
                .bind(&body)
                .bind(&notice_post_id)
                .bind(visible_until_ms)
                .bind(&operator_key)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                append_audit_in(
                    connection,
                    operator,
                    now_ms,
                    device_key,
                    AuditEvent::BroadcastSent {
                        broadcast_id: broadcast_id.clone(),
                        kind: kind.as_str().to_owned(),
                        severity: severity.as_str().to_owned(),
                    },
                )
                .await?;
                let broadcast = BroadcastView {
                    id: broadcast_id,
                    kind,
                    severity,
                    title,
                    body,
                    notice_post_id,
                    visible_until_ms,
                    created_by: operator_key,
                    created_at_ms: now_ms,
                    retracted_at_ms: None,
                    retracted_by: None,
                    dismissed: false,
                    read: false,
                };
                let payload = serde_json::to_string(&broadcast).map_err(encode_error)?;
                let live_event = insert_live_event_in(connection, "broadcast", None, None, &payload, now_ms).await?;
                Ok(Verdict::Commit(CreatedBroadcast { broadcast, live_event }))
            })
        })
        .await
}

pub(crate) async fn retract_broadcast(
    store: &Store,
    operator: AccountId,
    device_key: Option<DeviceKeyFingerprint>,
    broadcast_id: String,
    now_ms: i64,
) -> Result<CreatedBroadcast, CommunityWriteError> {
    let operator_key = operator.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let row = sqlx::query(
                    "SELECT id, kind, severity, title, body, notice_post_id, visible_until_ms, created_by, created_at_ms, retracted_at_ms, retracted_by FROM community_broadcasts WHERE id = $1",
                )
                .bind(&broadcast_id)
                .fetch_optional(&mut *connection)
                .await?;
                let Some(row) = row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                let mut broadcast = broadcast_from_row(&row, false, false)?;
                if broadcast.retracted_at_ms.is_some() {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Conflict("already_retracted", "이미 거둔 메시지입니다"))));
                }
                sqlx::query("UPDATE community_broadcasts SET retracted_at_ms = $2, retracted_by = $3 WHERE id = $1")
                    .bind(&broadcast_id)
                    .bind(now_ms)
                    .bind(&operator_key)
                    .execute(&mut *connection)
                    .await?;
                if let Some(notice_post_id) = broadcast.notice_post_id.as_deref() {
                    sqlx::query("UPDATE community_posts SET pinned_notice = 0, hidden = 1, hidden_reason = '공지 거둠', updated_at_ms = $2 WHERE id = $1")
                        .bind(notice_post_id)
                        .bind(now_ms)
                        .execute(&mut *connection)
                        .await?;
                }
                append_audit_in(
                    connection,
                    operator,
                    now_ms,
                    device_key,
                    AuditEvent::BroadcastRetracted { broadcast_id: broadcast_id.clone() },
                )
                .await?;
                broadcast.retracted_at_ms = Some(now_ms);
                broadcast.retracted_by = Some(operator_key);
                let payload = serde_json::json!({ "broadcastId": broadcast.id }).to_string();
                let live_event = insert_live_event_in(connection, "broadcast_retracted", None, None, &payload, now_ms).await?;
                Ok(Verdict::Commit(Ok(CreatedBroadcast { broadcast, live_event })))
            })
        })
        .await?
}

pub(crate) async fn list_ops_reports(store: &Store, now_ms: i64) -> Result<(Vec<ReportItemView>, Vec<SymbolSpikeView>), sqlx::Error> {
    let rows = sqlx::query(
        "SELECT r.id, r.target_kind, r.target_id, r.reporter_account, r.reason, r.status, r.created_at_ms, r.reviewed_by, r.reviewed_at_ms, r.target_author_account, r.target_author_name, (SELECT COUNT(*) FROM community_reports r2 WHERE r2.target_kind = r.target_kind AND r2.target_id = r.target_id) AS target_report_count, p.title AS post_title, p.body AS post_body, p.hidden AS post_hidden, p.auto_folded AS post_folded, p.editor_pick AS post_editor_pick, p.report_count AS post_report_count, c.body AS comment_body, c.hidden AS comment_hidden, NULLIF(m.body, '') AS chat_body, m.hidden AS chat_hidden, m.image_id AS chat_image_id FROM community_reports r LEFT JOIN community_posts p ON r.target_kind = 'post' AND p.id = r.target_id LEFT JOIN community_comments c ON r.target_kind = 'comment' AND c.id = r.target_id LEFT JOIN community_chat_messages m ON r.target_kind = 'chat' AND m.id = CAST(r.target_id AS INTEGER) AND CAST(m.id AS TEXT) = r.target_id ORDER BY CASE WHEN r.status = 'open' THEN 0 ELSE 1 END, r.created_at_ms DESC LIMIT 200",
    )
    .fetch_all(&store.readers)
    .await?;

    let mut chat_bodies = Vec::new();
    for row in &rows {
        if row.try_get::<String, _>("target_kind")? == ReportTargetKind::Chat.as_str()
            && let Some(body) = row.try_get::<Option<String>, _>("chat_body")?
            && let Ok(chat_id) = row.try_get::<String, _>("target_id")?.parse::<i64>()
        {
            chat_bodies.push((chat_id, body));
        }
    }
    let rendered_chats = render_chat_bodies(store, &chat_bodies).await?;

    let mut reports = Vec::with_capacity(rows.len());
    for row in rows {
        let kind_text: String = row.try_get("target_kind")?;
        let target_kind = ReportTargetKind::parse(&kind_text).ok_or_else(|| sqlx::Error::Decode(format!("unknown target kind {kind_text}").into()))?;
        let target_id: String = row.try_get("target_id")?;
        let computed_report_count: i64 = row.try_get("target_report_count")?;
        let (preview, hidden, folded, editor_pick, report_count) = match target_kind {
            ReportTargetKind::Post => {
                let title: Option<String> = row.try_get("post_title")?;
                let body: Option<String> = row.try_get("post_body")?;
                let preview = match (title, body) {
                    (Some(t), Some(b)) if !t.is_empty() => Some(format!("{t}: {}", b.chars().take(120).collect::<String>())),
                    (_, Some(b)) => Some(b.chars().take(120).collect()),
                    _ => None,
                };
                (
                    preview,
                    row.try_get::<Option<i64>, _>("post_hidden")?.unwrap_or(0) != 0,
                    row.try_get::<Option<i64>, _>("post_folded")?.unwrap_or(0) != 0,
                    row.try_get::<Option<i64>, _>("post_editor_pick")?.unwrap_or(0) != 0,
                    row.try_get::<Option<i64>, _>("post_report_count")?.unwrap_or(computed_report_count),
                )
            }
            ReportTargetKind::Comment => {
                let body: Option<String> = row.try_get("comment_body")?;
                (
                    body.map(|text| text.chars().take(120).collect()),
                    row.try_get::<Option<i64>, _>("comment_hidden")?.unwrap_or(0) != 0,
                    false,
                    false,
                    computed_report_count,
                )
            }
            ReportTargetKind::Chat => {
                let body = target_id.parse::<i64>().ok().and_then(|chat_id| rendered_chats.get(&chat_id)).map(|(body, _)| body.as_str());
                (
                    body.map(|text| text.chars().take(120).collect()),
                    row.try_get::<Option<i64>, _>("chat_hidden")?.unwrap_or(0) != 0,
                    false,
                    false,
                    computed_report_count,
                )
            }
        };
        reports.push(ReportItemView {
            id: row.try_get("id")?,
            target_kind,
            target_id,
            reporter_account: row.try_get("reporter_account")?,
            reason: row.try_get("reason")?,
            status: row.try_get("status")?,
            created_at_ms: row.try_get("created_at_ms")?,
            reviewed_by: row.try_get("reviewed_by")?,
            reviewed_at_ms: row.try_get("reviewed_at_ms")?,
            target_preview: preview,
            target_image_url: row.try_get::<Option<String>, _>("chat_image_id")?.map(|image_id| format!("/v1/community/images/{image_id}")),
            target_author_account: row.try_get("target_author_account")?,
            target_author_name: row.try_get("target_author_name")?,
            target_hidden: hidden,
            target_folded: folded,
            target_editor_pick: editor_pick,
            target_report_count: report_count,
        });
    }

    let spike_cutoff = now_ms - REPORT_SPIKE_WINDOW_MS;
    let spike_rows = sqlx::query(
        "SELECT ps.symbol, COUNT(*) AS post_count, COUNT(DISTINCT p.author_account) AS unique_authors FROM community_post_symbols ps JOIN community_posts p ON p.id = ps.post_id WHERE p.created_at_ms >= $1 AND p.hidden = 0 GROUP BY ps.symbol HAVING COUNT(*) >= $2 ORDER BY post_count DESC LIMIT 20",
    )
    .bind(spike_cutoff)
    .bind(REPORT_SPIKE_MIN_POSTS)
    .fetch_all(&store.readers)
    .await?;
    let spikes = spike_rows
        .into_iter()
        .map(|row| {
            Ok(SymbolSpikeView {
                symbol: row.try_get("symbol")?,
                post_count: row.try_get("post_count")?,
                unique_authors: row.try_get("unique_authors")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;

    Ok((reports, spikes))
}

pub(crate) async fn set_editor_pick(
    store: &Store,
    operator: AccountId,
    post_id: String,
    explicit: Option<bool>,
    now_ms: i64,
) -> Result<PickOutcome, CommunityWriteError> {
    let operator_key = operator.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let row: Option<(i64, Option<String>, String)> =
                    sqlx::query_as("SELECT editor_pick, author_account, title FROM community_posts WHERE id = $1")
                        .bind(&post_id)
                        .fetch_optional(&mut *connection)
                        .await?;
                let Some((current, author_account, title)) = row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                let next = explicit.unwrap_or(current == 0);
                sqlx::query("UPDATE community_posts SET editor_pick = $2, updated_at_ms = $3 WHERE id = $1")
                    .bind(&post_id)
                    .bind(i64::from(next))
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                let mut live_event = None;
                if next && current == 0
                    && let Some(target_account) = author_account.as_deref()
                    && target_account != operator_key
                {
                    let inbox_id = new_id("inb");
                    let notif_title = "글이 운영 추천에 선정되었습니다".to_owned();
                    let notif_body = if title.is_empty() { "작성한 글이 운영 추천으로 선정되었습니다".to_owned() } else { title };
                    sqlx::query(
                        "INSERT INTO community_inbox_items (id, account_id, kind, title, body, ref_id, read_at_ms, created_at_ms) VALUES ($1, $2, 'editor_pick', $3, $4, $5, NULL, $6)",
                    )
                    .bind(&inbox_id)
                    .bind(target_account)
                    .bind(&notif_title)
                    .bind(&notif_body)
                    .bind(&post_id)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                    let item = InboxItemView {
                        id: inbox_id,
                        kind: "editor_pick".to_owned(),
                        title: notif_title,
                        body: notif_body,
                        ref_id: Some(post_id.clone()),
                        read_at_ms: None,
                        created_at_ms: now_ms,
                    };
                    let payload = serde_json::to_string(&item).map_err(encode_error)?;
                    live_event = Some(insert_live_event_in(connection, "inbox", Some(target_account), None, &payload, now_ms).await?);
                }
                Ok(Verdict::Commit(Ok(PickOutcome { editor_pick: next, live_event })))
            })
        })
        .await?
}

pub(super) async fn mark_open_reports_reviewed_in(
    connection: &mut SqliteConnection,
    operator: AccountId,
    target_kind: ReportTargetKind,
    target_id: &str,
    now_ms: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE community_reports SET status = 'reviewed', reviewed_by = $3, reviewed_at_ms = $4 WHERE target_kind = $1 AND target_id = $2 AND status = 'open'",
    )
    .bind(target_kind.as_str())
    .bind(target_id)
    .bind(operator.to_base64url())
    .bind(now_ms)
    .execute(&mut *connection)
    .await?;
    Ok(())
}

pub(crate) async fn hide_post(
    store: &Store,
    operator: AccountId,
    post_id: String,
    hidden: bool,
    reason: Option<String>,
    now_ms: i64,
) -> Result<HideOutcome, CommunityWriteError> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let reason_clean = if hidden { reason.map(|text| text.trim().to_owned()).filter(|text| !text.is_empty()) } else { None };
                let updated = sqlx::query("UPDATE community_posts SET hidden = $2, hidden_reason = $3, updated_at_ms = $4 WHERE id = $1")
                    .bind(&post_id)
                    .bind(i64::from(hidden))
                    .bind(&reason_clean)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                if updated == 0 {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                if hidden {
                    mark_open_reports_reviewed_in(connection, operator, ReportTargetKind::Post, &post_id, now_ms).await?;
                }
                Ok(Verdict::Commit(Ok(HideOutcome { hidden, hidden_reason: reason_clean })))
            })
        })
        .await?
}

pub(crate) async fn hide_comment(
    store: &Store,
    operator: AccountId,
    comment_id: String,
    hidden: bool,
    reason: Option<String>,
    now_ms: i64,
) -> Result<HideOutcome, CommunityWriteError> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let row: Option<(String, i64)> = sqlx::query_as("SELECT post_id, hidden FROM community_comments WHERE id = $1")
                    .bind(&comment_id)
                    .fetch_optional(&mut *connection)
                    .await?;
                let Some((post_id, prev_hidden)) = row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                let reason_clean = if hidden { reason.map(|text| text.trim().to_owned()).filter(|text| !text.is_empty()) } else { None };
                sqlx::query("UPDATE community_comments SET hidden = $2, hidden_reason = $3 WHERE id = $1")
                    .bind(&comment_id)
                    .bind(i64::from(hidden))
                    .bind(&reason_clean)
                    .execute(&mut *connection)
                    .await?;
                if prev_hidden == 0 && hidden {
                    sqlx::query("UPDATE community_posts SET comment_count = MAX(0, comment_count - 1) WHERE id = $1")
                        .bind(&post_id)
                        .execute(&mut *connection)
                        .await?;
                } else if prev_hidden != 0 && !hidden {
                    sqlx::query("UPDATE community_posts SET comment_count = comment_count + 1 WHERE id = $1")
                        .bind(&post_id)
                        .execute(&mut *connection)
                        .await?;
                }
                if hidden {
                    mark_open_reports_reviewed_in(connection, operator, ReportTargetKind::Comment, &comment_id, now_ms).await?;
                }
                Ok(Verdict::Commit(Ok(HideOutcome { hidden, hidden_reason: reason_clean })))
            })
        })
        .await?
}

pub(crate) async fn resolve_post_reports(
    store: &Store,
    operator: AccountId,
    post_id: String,
    keep_folded: bool,
    now_ms: i64,
) -> Result<bool, CommunityWriteError> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let post_exists = sqlx::query("UPDATE community_posts SET auto_folded = $2, report_reviewed_at_ms = $3, updated_at_ms = $3 WHERE id = $1")
                    .bind(&post_id)
                    .bind(i64::from(keep_folded))
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected()
                    > 0;
                if review_reports_of_in(connection, operator, ReportTargetKind::Post, &post_id, post_exists, now_ms).await? == ReportTarget::Unknown {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                Ok(Verdict::Commit(Ok(post_exists && keep_folded)))
            })
        })
        .await?
}

pub(crate) async fn resolve_comment_reports(store: &Store, operator: AccountId, comment_id: String, now_ms: i64) -> Result<(), CommunityWriteError> {
    resolve_reports_of(store, operator, ReportTargetKind::Comment, "SELECT EXISTS(SELECT 1 FROM community_comments WHERE id = $1)", comment_id, now_ms).await
}

pub(crate) async fn resolve_chat_reports(store: &Store, operator: AccountId, chat_id: String, now_ms: i64) -> Result<(), CommunityWriteError> {
    resolve_reports_of(
        store,
        operator,
        ReportTargetKind::Chat,
        "SELECT EXISTS(SELECT 1 FROM community_chat_messages WHERE id = CAST($1 AS INTEGER) AND CAST(id AS TEXT) = $1 AND deleted_at_ms IS NULL)",
        chat_id,
        now_ms,
    )
    .await
}

async fn resolve_reports_of(
    store: &Store,
    operator: AccountId,
    target_kind: ReportTargetKind,
    target_exists_sql: &'static str,
    target_id: String,
    now_ms: i64,
) -> Result<(), CommunityWriteError> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let target_exists: bool = sqlx::query_scalar(target_exists_sql).bind(&target_id).fetch_one(&mut *connection).await?;
                if review_reports_of_in(connection, operator, target_kind, &target_id, target_exists, now_ms).await? == ReportTarget::Unknown {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                Ok(Verdict::Commit(Ok(())))
            })
        })
        .await?
}

async fn review_reports_of_in(
    connection: &mut SqliteConnection,
    operator: AccountId,
    target_kind: ReportTargetKind,
    target_id: &str,
    target_exists: bool,
    now_ms: i64,
) -> Result<ReportTarget, sqlx::Error> {
    let known = target_exists
        || sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM community_reports WHERE target_kind = $1 AND target_id = $2)")
            .bind(target_kind.as_str())
            .bind(target_id)
            .fetch_one(&mut *connection)
            .await?;
    if !known {
        return Ok(ReportTarget::Unknown);
    }
    mark_open_reports_reviewed_in(connection, operator, target_kind, target_id, now_ms).await?;
    Ok(ReportTarget::Reviewed)
}

pub(crate) async fn list_sanctions(store: &Store, now_ms: i64) -> Result<Vec<SanctionView>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, account_id, duration, reason, expires_at_ms, issued_by, created_at_ms, lifted_at_ms FROM community_sanctions ORDER BY created_at_ms DESC, rowid DESC LIMIT 200",
    )
    .fetch_all(&store.readers)
    .await?;
    rows.into_iter()
        .map(|row| {
            let duration_text: String = row.try_get("duration")?;
            let duration = SanctionDuration::parse(&duration_text).ok_or_else(|| sqlx::Error::Decode(format!("unknown duration {duration_text}").into()))?;
            let expires_at_ms: Option<i64> = row.try_get("expires_at_ms")?;
            let lifted_at_ms: Option<i64> = row.try_get("lifted_at_ms")?;
            let active = lifted_at_ms.is_none() && expires_at_ms.is_none_or(|exp| exp > now_ms);
            Ok(SanctionView {
                id: row.try_get("id")?,
                account_id: row.try_get("account_id")?,
                duration,
                reason: row.try_get("reason")?,
                expires_at_ms,
                issued_by: row.try_get("issued_by")?,
                created_at_ms: row.try_get("created_at_ms")?,
                lifted_at_ms,
                active,
            })
        })
        .collect()
}

pub(crate) async fn create_sanction(
    store: &Store,
    operator: AccountId,
    target_account: String,
    duration: SanctionDuration,
    reason: String,
    now_ms: i64,
) -> Result<SanctionView, sqlx::Error> {
    let id = new_id("snc");
    let issued_by = operator.to_base64url();
    let expires_at_ms = duration.duration_ms().map(|delta| now_ms + delta);
    let id_clone = id.clone();
    let target_clone = target_account.clone();
    let reason_clone = reason.clone();
    let issued_clone = issued_by.clone();
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query(
                    "INSERT INTO community_sanctions (id, account_id, duration, reason, expires_at_ms, issued_by, created_at_ms, lifted_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)",
                )
                .bind(&id_clone)
                .bind(&target_clone)
                .bind(duration.as_str())
                .bind(&reason_clone)
                .bind(expires_at_ms)
                .bind(&issued_clone)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await?;
    Ok(SanctionView {
        id,
        account_id: target_account,
        duration,
        reason,
        expires_at_ms,
        issued_by,
        created_at_ms: now_ms,
        lifted_at_ms: None,
        active: true,
    })
}

pub(crate) async fn lift_sanction(store: &Store, sanction_id: String, now_ms: i64) -> Result<(), CommunityWriteError> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let updated = sqlx::query("UPDATE community_sanctions SET lifted_at_ms = $2 WHERE id = $1 AND lifted_at_ms IS NULL")
                    .bind(&sanction_id)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                if updated == 0 {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                Ok(Verdict::Commit(Ok(())))
            })
        })
        .await?
}
