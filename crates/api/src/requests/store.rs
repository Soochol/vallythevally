use super::model::{
    MyRequestListResponse, OpsRequestFilter, OpsRequestListResponse, OpsRequestStatusAction, OpsRequestSummaryResponse, RequestDetailView, RequestImageView, RequestKind, RequestMessageRole,
    RequestMessageView, RequestStatus, RequestSummaryView, ScreenContext,
};
use super::policy::{
    OPS_AUTHOR_NAME, ORPHAN_IMAGE_RETENTION_MS, REQUEST_INBOX_KIND, REQUEST_RATE_LIMIT_MAX, REQUEST_RATE_WINDOW_MS, REQUEST_REPLY_INBOX_TITLE, REQUEST_RETENTION_MS, ValidatedCreateRequest,
    has_unread_reply, inbox_preview, next_status_on_reopen,
};
use crate::community::live::LiveRecord;
use crate::community::model::InboxItemView;
use crate::community::store::{insert_live_event_in, new_id};
use crate::store::{Store, Verdict, encode_error};
use contract::ticket::AccountId;
use sqlx::{Row, SqliteConnection};

const SELECT_MY_SUMMARIES_SQL: &str = "SELECT id, kind, status, first_line, author_name_snapshot, created_at_ms, last_message_at_ms, last_message_role, user_read_at_ms, closed_at_ms FROM user_requests WHERE author_account = $1 ORDER BY last_message_at_ms DESC, id DESC";
const SELECT_OPS_TODO_SUMMARIES_SQL: &str = "SELECT id, kind, status, first_line, author_name_snapshot, created_at_ms, last_message_at_ms, last_message_role, user_read_at_ms, closed_at_ms FROM user_requests WHERE status = 'waiting' ORDER BY last_message_at_ms ASC, created_at_ms ASC";
const SELECT_OPS_ALL_SUMMARIES_SQL: &str = "SELECT id, kind, status, first_line, author_name_snapshot, created_at_ms, last_message_at_ms, last_message_role, user_read_at_ms, closed_at_ms FROM user_requests ORDER BY last_message_at_ms DESC, created_at_ms DESC";
const SELECT_DETAIL_BY_ID_SQL: &str = "SELECT id, kind, status, first_line, author_name_snapshot, screen_context_json, created_at_ms, last_message_at_ms, last_message_role, user_read_at_ms, closed_at_ms FROM user_requests WHERE id = $1";
const SELECT_DETAIL_BY_ID_AND_AUTHOR_SQL: &str = "SELECT id, kind, status, first_line, author_name_snapshot, screen_context_json, created_at_ms, last_message_at_ms, last_message_role, user_read_at_ms, closed_at_ms FROM user_requests WHERE id = $1 AND author_account = $2";

pub(crate) enum RequestWriteError {
    NotFound,
    Invalid(&'static str),
    RateLimited { wait_ms: i64 },
    Database(sqlx::Error),
}

impl From<sqlx::Error> for RequestWriteError {
    fn from(error: sqlx::Error) -> Self {
        RequestWriteError::Database(error)
    }
}

fn image_url(id: &str) -> String {
    format!("/v1/requests/images/{id}")
}

fn parse_kind(raw: &str) -> Result<RequestKind, sqlx::Error> {
    RequestKind::parse(raw).ok_or_else(|| sqlx::Error::Decode(format!("unknown request kind {raw}").into()))
}

fn parse_status(raw: &str) -> Result<RequestStatus, sqlx::Error> {
    RequestStatus::parse(raw).ok_or_else(|| sqlx::Error::Decode(format!("unknown request status {raw}").into()))
}

fn parse_role(raw: &str) -> Result<RequestMessageRole, sqlx::Error> {
    RequestMessageRole::parse(raw).ok_or_else(|| sqlx::Error::Decode(format!("unknown request role {raw}").into()))
}

fn summary_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<RequestSummaryView, sqlx::Error> {
    let kind_text: String = row.try_get("kind")?;
    let status_text: String = row.try_get("status")?;
    let role_text: String = row.try_get("last_message_role")?;
    let last_message_role = parse_role(&role_text)?;
    let last_message_at_ms: i64 = row.try_get("last_message_at_ms")?;
    let user_read_at_ms: i64 = row.try_get("user_read_at_ms")?;
    Ok(RequestSummaryView {
        id: row.try_get("id")?,
        kind: parse_kind(&kind_text)?,
        status: parse_status(&status_text)?,
        first_line: row.try_get("first_line")?,
        author_name: row.try_get("author_name_snapshot")?,
        created_at_ms: row.try_get("created_at_ms")?,
        last_message_at_ms,
        last_message_role,
        has_unread_reply: has_unread_reply(last_message_role, last_message_at_ms, user_read_at_ms),
        closed_at_ms: row.try_get("closed_at_ms")?,
    })
}

fn detail_from_parts(
    row: &sqlx::sqlite::SqliteRow,
    images: Vec<RequestImageView>,
    messages: Vec<RequestMessageView>,
) -> Result<RequestDetailView, sqlx::Error> {
    let kind_text: String = row.try_get("kind")?;
    let status_text: String = row.try_get("status")?;
    let role_text: String = row.try_get("last_message_role")?;
    let last_message_role = parse_role(&role_text)?;
    let last_message_at_ms: i64 = row.try_get("last_message_at_ms")?;
    let user_read_at_ms: i64 = row.try_get("user_read_at_ms")?;
    let screen_context_json: Option<String> = row.try_get("screen_context_json")?;
    let screen_context = screen_context_json
        .as_deref()
        .map(serde_json::from_str::<ScreenContext>)
        .transpose()
        .map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
    Ok(RequestDetailView {
        id: row.try_get("id")?,
        kind: parse_kind(&kind_text)?,
        status: parse_status(&status_text)?,
        first_line: row.try_get("first_line")?,
        author_name: row.try_get("author_name_snapshot")?,
        screen_context,
        images,
        messages,
        created_at_ms: row.try_get("created_at_ms")?,
        last_message_at_ms,
        last_message_role,
        has_unread_reply: has_unread_reply(last_message_role, last_message_at_ms, user_read_at_ms),
        closed_at_ms: row.try_get("closed_at_ms")?,
    })
}

fn image_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<RequestImageView, sqlx::Error> {
    let id: String = row.try_get("id")?;
    Ok(RequestImageView {
        url: image_url(&id),
        id,
        mime: row.try_get("mime")?,
        width: row.try_get("width")?,
        height: row.try_get("height")?,
    })
}

fn message_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<RequestMessageView, sqlx::Error> {
    let role_text: String = row.try_get("author_role")?;
    Ok(RequestMessageView {
        id: row.try_get("id")?,
        author_role: parse_role(&role_text)?,
        author_name: row.try_get("author_name_snapshot")?,
        body: row.try_get("body")?,
        created_at_ms: row.try_get("created_at_ms")?,
    })
}

async fn load_detail_in(connection: &mut SqliteConnection, id: &str) -> Result<Option<RequestDetailView>, sqlx::Error> {
    let Some(row) = sqlx::query(SELECT_DETAIL_BY_ID_SQL).bind(id).fetch_optional(&mut *connection).await? else {
        return Ok(None);
    };
    let image_rows = sqlx::query("SELECT id, mime, width, height FROM user_request_images WHERE request_id = $1 ORDER BY position ASC")
        .bind(id)
        .fetch_all(&mut *connection)
        .await?;
    let images = image_rows.iter().map(image_from_row).collect::<Result<Vec<_>, _>>()?;
    let message_rows = sqlx::query("SELECT id, author_role, author_name_snapshot, body, created_at_ms FROM user_request_messages WHERE request_id = $1 ORDER BY created_at_ms ASC, rowid ASC")
        .bind(id)
        .fetch_all(&mut *connection)
        .await?;
    let messages = message_rows.iter().map(message_from_row).collect::<Result<Vec<_>, _>>()?;
    Ok(Some(detail_from_parts(&row, images, messages)?))
}

async fn hydrate_detail_readers(store: &Store, row: sqlx::sqlite::SqliteRow) -> Result<RequestDetailView, sqlx::Error> {
    let id: String = row.try_get("id")?;
    let image_rows = sqlx::query("SELECT id, mime, width, height FROM user_request_images WHERE request_id = $1 ORDER BY position ASC")
        .bind(&id)
        .fetch_all(&store.readers)
        .await?;
    let images = image_rows.iter().map(image_from_row).collect::<Result<Vec<_>, _>>()?;
    let message_rows = sqlx::query("SELECT id, author_role, author_name_snapshot, body, created_at_ms FROM user_request_messages WHERE request_id = $1 ORDER BY created_at_ms ASC, rowid ASC")
        .bind(&id)
        .fetch_all(&store.readers)
        .await?;
    let messages = message_rows.iter().map(message_from_row).collect::<Result<Vec<_>, _>>()?;
    detail_from_parts(&row, images, messages)
}

pub(crate) async fn store_request_image(
    store: &Store,
    owner_account: AccountId,
    mime: &'static str,
    bytes: Vec<u8>,
    width: u32,
    height: u32,
    now_ms: i64,
) -> Result<RequestImageView, sqlx::Error> {
    let id = new_id("rimg");
    let owner_key = owner_account.to_base64url();
    let width_i64 = i64::from(width);
    let height_i64 = i64::from(height);
    let id_clone = id.clone();
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query(
                    "INSERT INTO user_request_images (id, owner_account, request_id, position, mime, bytes, width, height, created_at_ms) VALUES ($1, $2, NULL, 0, $3, $4, $5, $6, $7)",
                )
                .bind(&id_clone)
                .bind(&owner_key)
                .bind(mime)
                .bind(&bytes)
                .bind(width_i64)
                .bind(height_i64)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await?;
    Ok(RequestImageView {
        url: image_url(&id),
        id,
        mime: mime.to_owned(),
        width: width_i64,
        height: height_i64,
    })
}

pub(crate) async fn load_request_image(store: &Store, id: &str, caller: AccountId, is_operator: bool) -> Result<Option<(String, Vec<u8>)>, sqlx::Error> {
    let row = if is_operator {
        sqlx::query_as("SELECT mime, bytes FROM user_request_images WHERE id = $1")
            .bind(id)
            .fetch_optional(&store.readers)
            .await?
    } else {
        let caller_key = caller.to_base64url();
        sqlx::query_as("SELECT mime, bytes FROM user_request_images WHERE id = $1 AND owner_account = $2")
            .bind(id)
            .bind(&caller_key)
            .fetch_optional(&store.readers)
            .await?
    };
    Ok(row)
}

pub(crate) async fn create_request(
    store: &Store,
    author_account: AccountId,
    author_name: String,
    validated: ValidatedCreateRequest,
    now_ms: i64,
) -> Result<RequestDetailView, RequestWriteError> {
    let request_id = new_id("req");
    let message_id = new_id("rmsg");
    let submission_id = new_id("rsub");
    let author_key = author_account.to_base64url();
    let cutoff_ms = now_ms - REQUEST_RATE_WINDOW_MS;
    store
        .synced(move |connection| {
            Box::pin(async move {
                let (recent_count, oldest_created): (i64, Option<i64>) = sqlx::query_as(
                    "SELECT COUNT(*), MIN(created_at_ms) FROM user_request_submissions WHERE account_id = $1 AND created_at_ms > $2",
                )
                .bind(&author_key)
                .bind(cutoff_ms)
                .fetch_one(&mut *connection)
                .await?;
                if recent_count >= REQUEST_RATE_LIMIT_MAX {
                    let wait_ms = (oldest_created.unwrap_or(now_ms) + REQUEST_RATE_WINDOW_MS - now_ms).max(1_000);
                    return Ok(Verdict::Rollback(Err(RequestWriteError::RateLimited { wait_ms })));
                }

                let mut images = Vec::with_capacity(validated.image_ids.len());
                for image_id in &validated.image_ids {
                    let row = sqlx::query(
                        "SELECT id, mime, width, height FROM user_request_images WHERE id = $1 AND owner_account = $2 AND request_id IS NULL",
                    )
                    .bind(image_id)
                    .bind(&author_key)
                    .fetch_optional(&mut *connection)
                    .await?;
                    let Some(row) = row else {
                        return Ok(Verdict::Rollback(Err(RequestWriteError::Invalid("첨부할 이미지를 찾을 수 없습니다"))));
                    };
                    images.push(image_from_row(&row)?);
                }

                let screen_context_json = validated
                    .screen_context
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()
                    .map_err(encode_error)?;

                sqlx::query(
                    "INSERT INTO user_requests (id, author_account, author_name_snapshot, kind, status, first_line, screen_context_json, created_at_ms, last_message_at_ms, last_message_role, user_read_at_ms, closed_at_ms) VALUES ($1, $2, $3, $4, 'waiting', $5, $6, $7, $7, 'user', $7, NULL)",
                )
                .bind(&request_id)
                .bind(&author_key)
                .bind(&author_name)
                .bind(validated.kind.as_str())
                .bind(&validated.first_line)
                .bind(&screen_context_json)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;

                sqlx::query(
                    "INSERT INTO user_request_messages (id, request_id, author_role, author_account, author_name_snapshot, body, created_at_ms) VALUES ($1, $2, 'user', $3, $4, $5, $6)",
                )
                .bind(&message_id)
                .bind(&request_id)
                .bind(&author_key)
                .bind(&author_name)
                .bind(&validated.body)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;

                for (position, image) in images.iter().enumerate() {
                    let updated = sqlx::query(
                        "UPDATE user_request_images SET request_id = $1, position = $2 WHERE id = $3 AND owner_account = $4 AND request_id IS NULL",
                    )
                    .bind(&request_id)
                    .bind(i64::try_from(position).unwrap_or(0))
                    .bind(&image.id)
                    .bind(&author_key)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                    if updated != 1 {
                        return Ok(Verdict::Rollback(Err(RequestWriteError::Invalid("첨부할 이미지를 찾을 수 없습니다"))));
                    }
                }

                sqlx::query("INSERT INTO user_request_submissions (id, account_id, created_at_ms) VALUES ($1, $2, $3)")
                    .bind(&submission_id)
                    .bind(&author_key)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;

                let detail = RequestDetailView {
                    id: request_id,
                    kind: validated.kind,
                    status: RequestStatus::Waiting,
                    first_line: validated.first_line,
                    author_name: author_name.clone(),
                    screen_context: validated.screen_context,
                    images,
                    messages: vec![RequestMessageView {
                        id: message_id,
                        author_role: RequestMessageRole::User,
                        author_name,
                        body: validated.body,
                        created_at_ms: now_ms,
                    }],
                    created_at_ms: now_ms,
                    last_message_at_ms: now_ms,
                    last_message_role: RequestMessageRole::User,
                    has_unread_reply: false,
                    closed_at_ms: None,
                };
                Ok(Verdict::Commit(Ok(detail)))
            })
        })
        .await?
}

pub(crate) async fn list_my_requests(store: &Store, caller: AccountId) -> Result<MyRequestListResponse, sqlx::Error> {
    let caller_key = caller.to_base64url();
    let rows = sqlx::query(SELECT_MY_SUMMARIES_SQL).bind(&caller_key).fetch_all(&store.readers).await?;
    let items = rows.iter().map(summary_from_row).collect::<Result<Vec<_>, _>>()?;
    let unread_count = items.iter().filter(|item| item.has_unread_reply).count() as i64;
    Ok(MyRequestListResponse { items, unread_count })
}

pub(crate) async fn get_my_request(store: &Store, caller: AccountId, id: &str) -> Result<Option<RequestDetailView>, sqlx::Error> {
    let caller_key = caller.to_base64url();
    let Some(row) = sqlx::query(SELECT_DETAIL_BY_ID_AND_AUTHOR_SQL).bind(id).bind(&caller_key).fetch_optional(&store.readers).await? else {
        return Ok(None);
    };
    Ok(Some(hydrate_detail_readers(store, row).await?))
}

pub(crate) async fn mark_my_request_read(store: &Store, caller: AccountId, id: String, now_ms: i64) -> Result<(), RequestWriteError> {
    let caller_key = caller.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let updated = sqlx::query(
                    "UPDATE user_requests SET user_read_at_ms = MAX(user_read_at_ms, last_message_at_ms, $3) WHERE id = $1 AND author_account = $2",
                )
                .bind(&id)
                .bind(&caller_key)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?
                .rows_affected();
                if updated == 0 {
                    return Ok(Verdict::Rollback(Err(RequestWriteError::NotFound)));
                }
                sqlx::query(
                    "UPDATE community_inbox_items SET read_at_ms = $4 WHERE account_id = $1 AND kind = $2 AND ref_id = $3 AND read_at_ms IS NULL",
                )
                .bind(&caller_key)
                .bind(REQUEST_INBOX_KIND)
                .bind(&id)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                Ok(Verdict::Commit(Ok(())))
            })
        })
        .await?
}

pub(crate) async fn append_user_message(
    store: &Store,
    caller: AccountId,
    author_name: String,
    id: String,
    body: String,
    now_ms: i64,
) -> Result<RequestDetailView, RequestWriteError> {
    let caller_key = caller.to_base64url();
    let message_id = new_id("rmsg");
    store
        .synced(move |connection| {
            Box::pin(async move {
                let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM user_requests WHERE id = $1 AND author_account = $2)")
                    .bind(&id)
                    .bind(&caller_key)
                    .fetch_one(&mut *connection)
                    .await?;
                if !exists {
                    return Ok(Verdict::Rollback(Err(RequestWriteError::NotFound)));
                }
                sqlx::query(
                    "INSERT INTO user_request_messages (id, request_id, author_role, author_account, author_name_snapshot, body, created_at_ms) VALUES ($1, $2, 'user', $3, $4, $5, $6)",
                )
                .bind(&message_id)
                .bind(&id)
                .bind(&caller_key)
                .bind(&author_name)
                .bind(&body)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                sqlx::query(
                    "UPDATE user_requests SET status = 'waiting', closed_at_ms = NULL, last_message_at_ms = $2, last_message_role = 'user', user_read_at_ms = MAX(user_read_at_ms, $2) WHERE id = $1",
                )
                .bind(&id)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                let Some(detail) = load_detail_in(connection, &id).await? else {
                    return Ok(Verdict::Rollback(Err(RequestWriteError::NotFound)));
                };
                Ok(Verdict::Commit(Ok(detail)))
            })
        })
        .await?
}

pub(crate) async fn delete_my_request(store: &Store, caller: AccountId, id: String) -> Result<(), RequestWriteError> {
    let caller_key = caller.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let deleted = sqlx::query("DELETE FROM user_requests WHERE id = $1 AND author_account = $2")
                    .bind(&id)
                    .bind(&caller_key)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                if deleted == 0 {
                    return Ok(Verdict::Rollback(Err(RequestWriteError::NotFound)));
                }
                sqlx::query("DELETE FROM community_inbox_items WHERE kind = $1 AND ref_id = $2")
                    .bind(REQUEST_INBOX_KIND)
                    .bind(&id)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(Ok(())))
            })
        })
        .await?
}

pub(crate) async fn ops_list_requests(store: &Store, filter: OpsRequestFilter) -> Result<OpsRequestListResponse, sqlx::Error> {
    let query = match filter {
        OpsRequestFilter::Todo => SELECT_OPS_TODO_SUMMARIES_SQL,
        OpsRequestFilter::All => SELECT_OPS_ALL_SUMMARIES_SQL,
    };
    let rows = sqlx::query(query).fetch_all(&store.readers).await?;
    let items = rows.iter().map(summary_from_row).collect::<Result<Vec<_>, _>>()?;
    let waiting_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_requests WHERE status = 'waiting'")
        .fetch_one(&store.readers)
        .await?;
    let total_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_requests")
        .fetch_one(&store.readers)
        .await?;
    Ok(OpsRequestListResponse { items, waiting_count, total_count })
}

pub(crate) async fn ops_summary(store: &Store) -> Result<OpsRequestSummaryResponse, sqlx::Error> {
    let waiting_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_requests WHERE status = 'waiting'")
        .fetch_one(&store.readers)
        .await?;
    Ok(OpsRequestSummaryResponse { waiting_count })
}

pub(crate) async fn ops_get_request(store: &Store, id: &str) -> Result<Option<RequestDetailView>, sqlx::Error> {
    let Some(row) = sqlx::query(SELECT_DETAIL_BY_ID_SQL).bind(id).fetch_optional(&store.readers).await? else {
        return Ok(None);
    };
    Ok(Some(hydrate_detail_readers(store, row).await?))
}

pub(crate) async fn ops_reply_request(
    store: &Store,
    operator_account: AccountId,
    id: String,
    body: String,
    now_ms: i64,
) -> Result<(RequestDetailView, LiveRecord), RequestWriteError> {
    let operator_key = operator_account.to_base64url();
    let message_id = new_id("rmsg");
    let inbox_id = new_id("inb");
    let preview = inbox_preview(&body);
    store
        .synced(move |connection| {
            Box::pin(async move {
                let author_account: Option<String> = sqlx::query_scalar("SELECT author_account FROM user_requests WHERE id = $1")
                    .bind(&id)
                    .fetch_optional(&mut *connection)
                    .await?;
                let Some(author_account) = author_account else {
                    return Ok(Verdict::Rollback(Err(RequestWriteError::NotFound)));
                };
                sqlx::query(
                    "INSERT INTO user_request_messages (id, request_id, author_role, author_account, author_name_snapshot, body, created_at_ms) VALUES ($1, $2, 'ops', $3, $4, $5, $6)",
                )
                .bind(&message_id)
                .bind(&id)
                .bind(&operator_key)
                .bind(OPS_AUTHOR_NAME)
                .bind(&body)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                sqlx::query(
                    "UPDATE user_requests SET status = 'answered', closed_at_ms = NULL, last_message_at_ms = $2, last_message_role = 'ops', user_read_at_ms = MIN(user_read_at_ms, $2 - 1) WHERE id = $1",
                )
                .bind(&id)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                sqlx::query(
                    "INSERT INTO community_inbox_items (id, account_id, kind, title, body, ref_id, read_at_ms, created_at_ms) VALUES ($1, $2, $3, $4, $5, $6, NULL, $7)",
                )
                .bind(&inbox_id)
                .bind(&author_account)
                .bind(REQUEST_INBOX_KIND)
                .bind(REQUEST_REPLY_INBOX_TITLE)
                .bind(&preview)
                .bind(&id)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                let item = InboxItemView {
                    id: inbox_id,
                    kind: REQUEST_INBOX_KIND.to_owned(),
                    title: REQUEST_REPLY_INBOX_TITLE.to_owned(),
                    body: preview,
                    ref_id: Some(id.clone()),
                    read_at_ms: None,
                    created_at_ms: now_ms,
                };
                let payload = serde_json::to_string(&item).map_err(encode_error)?;
                let live_record = insert_live_event_in(connection, "inbox", Some(&author_account), None, &payload, now_ms).await?;
                let Some(detail) = load_detail_in(connection, &id).await? else {
                    return Ok(Verdict::Rollback(Err(RequestWriteError::NotFound)));
                };
                Ok(Verdict::Commit(Ok((detail, live_record))))
            })
        })
        .await?
}

pub(crate) async fn ops_update_status(
    store: &Store,
    id: String,
    action: OpsRequestStatusAction,
    now_ms: i64,
) -> Result<RequestDetailView, RequestWriteError> {
    store
        .synced(move |connection| {
            Box::pin(async move {
                let last_role_raw: Option<String> = sqlx::query_scalar("SELECT last_message_role FROM user_requests WHERE id = $1")
                    .bind(&id)
                    .fetch_optional(&mut *connection)
                    .await?;
                let Some(last_role_raw) = last_role_raw else {
                    return Ok(Verdict::Rollback(Err(RequestWriteError::NotFound)));
                };
                let last_role = parse_role(&last_role_raw)?;
                let (next_status, next_closed_at) = match action {
                    OpsRequestStatusAction::Done => (RequestStatus::Done, Some(now_ms)),
                    OpsRequestStatusAction::Reopen => (next_status_on_reopen(last_role), None),
                };
                sqlx::query("UPDATE user_requests SET status = $2, closed_at_ms = $3 WHERE id = $1")
                    .bind(&id)
                    .bind(next_status.as_str())
                    .bind(next_closed_at)
                    .execute(&mut *connection)
                    .await?;
                let Some(detail) = load_detail_in(connection, &id).await? else {
                    return Ok(Verdict::Rollback(Err(RequestWriteError::NotFound)));
                };
                Ok(Verdict::Commit(Ok(detail)))
            })
        })
        .await?
}

pub(crate) async fn purge_expired_requests(store: &Store, now_ms: i64) -> Result<(), sqlx::Error> {
    let retention_cutoff = now_ms - REQUEST_RETENTION_MS;
    let submission_cutoff = now_ms - REQUEST_RATE_WINDOW_MS;
    let orphan_cutoff = now_ms - ORPHAN_IMAGE_RETENTION_MS;

    let has_expired_done: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM user_requests WHERE status = 'done' AND closed_at_ms IS NOT NULL AND closed_at_ms <= $1)",
    )
    .bind(retention_cutoff)
    .fetch_one(&store.readers)
    .await?;
    let has_expired_submissions: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM user_request_submissions WHERE created_at_ms <= $1)")
        .bind(submission_cutoff)
        .fetch_one(&store.readers)
        .await?;
    let has_expired_orphans: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM user_request_images WHERE request_id IS NULL AND created_at_ms <= $1)")
        .bind(orphan_cutoff)
        .fetch_one(&store.readers)
        .await?;
    if !has_expired_done && !has_expired_submissions && !has_expired_orphans {
        return Ok(());
    }

    store
        .synced(move |connection| {
            Box::pin(async move {
                if has_expired_done {
                    sqlx::query(
                        "DELETE FROM community_inbox_items WHERE kind = $1 AND ref_id IN (SELECT id FROM user_requests WHERE status = 'done' AND closed_at_ms IS NOT NULL AND closed_at_ms <= $2)",
                    )
                    .bind(REQUEST_INBOX_KIND)
                    .bind(retention_cutoff)
                    .execute(&mut *connection)
                    .await?;
                    sqlx::query("DELETE FROM user_requests WHERE status = 'done' AND closed_at_ms IS NOT NULL AND closed_at_ms <= $1")
                        .bind(retention_cutoff)
                        .execute(&mut *connection)
                        .await?;
                }
                if has_expired_submissions {
                    sqlx::query("DELETE FROM user_request_submissions WHERE created_at_ms <= $1")
                        .bind(submission_cutoff)
                        .execute(&mut *connection)
                        .await?;
                }
                if has_expired_orphans {
                    sqlx::query("DELETE FROM user_request_images WHERE request_id IS NULL AND created_at_ms <= $1")
                        .bind(orphan_cutoff)
                        .execute(&mut *connection)
                        .await?;
                }
                Ok(Verdict::Commit(()))
            })
        })
        .await
}
