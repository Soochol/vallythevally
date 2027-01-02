use super::image::{ImageError, ImageFormat, sanitize_image};
use super::live::{ConnectionGuard, LiveRecord};
use super::mention::validate_mentions;
use super::model::{
    ChatEraseScope, CountChatRequest, CountChatResponse, EraseChatRequest, EraseChatResponse, OpsChatDetailResponse, OpsChatListResponse,
    BroadcastListResponse, BroadcastResponse, ChatCallsResponse, ChatListResponse, CommunityProfileResponse, CreateBroadcastRequest, CreateCommentRequest, CreateCommentResponse, CreateMuteRequest, CreatePostRequest,
    CreatePostResponse, CreateReportRequest, CreateReportResponse, CreateSanctionRequest, FeedSort, HidePostRequest, HidePostResponse, ImageUploadResponse, InboxResponse, LiveFocusRequest,
    MarkChatCallsSeenRequest, MarkInboxReadRequest, MuteListResponse, MyLevelResponse, OpsReportsResponse, PickPostRequest, PickPostResponse, PostCategory, PostDetailResponse, PostKind, PostListResponse,
    ResolveReportsRequest, ResolveReportsResponse, SanctionListResponse, SanctionResponse, SendChatRequest, SendChatResponse, UpdateNicknameRequest, UpdateNicknameResponse, VoteResponse,
};
use super::policy::{
    DEFAULT_BROADCAST_HOURS, DISCLAIMER, MAX_BROADCAST_HOURS, validate_broadcast_content, validate_chat_body, validate_comment_body, validate_nickname, validate_report_reason,
    validate_chat_erase_scope, validate_sanction_reason, validate_symbol, validate_user_post,
};
use super::store::{self, CommunityWriteError, OpsChatFilter, OutgoingChat, PostFilter};
use crate::app::{AppState, Shared, parse_body};
use crate::error::ApiError;
use crate::read_limit::ReadClass;
use crate::store::SessionRecord;
use crate::store::ai::kst_time;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::header::{CONTENT_TYPE, HeaderName};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use contract::ticket::AccountId;
use futures_util::Stream;
use serde::Deserialize;
use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast::error::RecvError;

const IMAGE_UPLOAD_BODY_LIMIT: usize = 6 * 1024 * 1024;
const COMMUNITY_JSON_BODY_LIMIT: usize = 64 * 1024;
const LIVE_REPLAY_LIMIT: i64 = 500;
const LIVE_SESSION_RECHECK: Duration = Duration::from_secs(30);
const X_CONTENT_TYPE_OPTIONS: HeaderName = HeaderName::from_static("x-content-type-options");

pub(crate) fn routes() -> Router<Arc<AppState>> {
    let image_uploads = Router::new()
        .route("/v1/community/images", post(upload_image))
        .layer(DefaultBodyLimit::max(IMAGE_UPLOAD_BODY_LIMIT));

    let community = Router::new()
        .route("/v1/profile/nickname", put(update_nickname))
        .route("/v1/community/images/{id}", get(get_image))
        .route("/v1/community/posts", get(list_posts).post(create_post))
        .route("/v1/community/posts/{id}", get(get_post).delete(delete_post))
        .route("/v1/community/posts/{id}/comments", post(create_comment))
        .route("/v1/community/comments/{id}", delete(delete_comment))
        .route("/v1/community/posts/{id}/vote", post(toggle_vote))
        .route("/v1/community/reports", post(create_report))
        .route("/v1/community/mutes", get(list_mutes).post(add_mute))
        .route("/v1/community/mutes/{account_id}", delete(remove_mute))
        .route("/v1/community/profiles/{account_id}", get(get_profile))
        .route("/v1/community/me/level", get(get_my_level))
        .route("/v1/community/chat", get(list_chat).post(send_chat))
        .route("/v1/community/chat/calls", get(list_chat_calls))
        .route("/v1/community/chat/calls/seen", post(mark_chat_calls_seen))
        .route("/v1/community/chat/{id}", delete(delete_chat))
        .route("/v1/community/chat/{id}/vote", post(toggle_chat_vote))
        .route("/v1/community/inbox", get(get_inbox))
        .route("/v1/community/inbox/read", post(mark_inbox_read))
        .route("/v1/community/broadcasts/{id}/dismiss", post(dismiss_broadcast))
        .route("/v1/live", get(live_stream))
        .route("/v1/live/focus", post(live_focus))
        .route("/v1/ops/broadcasts", get(ops_list_broadcasts).post(ops_create_broadcast))
        .route("/v1/ops/broadcasts/{id}/retract", post(ops_retract_broadcast))
        .route("/v1/ops/community/reports", get(ops_list_reports))
        .route("/v1/ops/community/posts/{id}/pick", post(ops_pick_post))
        .route("/v1/ops/community/posts/{id}/hide", post(ops_hide_post))
        .route("/v1/ops/community/comments/{id}/hide", post(ops_hide_comment))
        .route("/v1/ops/community/posts/{id}/resolve-reports", post(ops_resolve_reports))
        .route("/v1/ops/community/comments/{id}/resolve-reports", post(ops_resolve_comment_reports))
        .route("/v1/ops/community/chat", get(ops_list_chat))
        .route("/v1/ops/community/chat/count", post(ops_count_chat))
        .route("/v1/ops/community/chat/erase", post(ops_erase_chat))
        .route("/v1/ops/community/chat/{id}", get(ops_get_chat))
        .route("/v1/ops/community/chat/{id}/resolve-reports", post(ops_resolve_chat_reports))
        .route("/v1/ops/community/sanctions", get(ops_list_sanctions).post(ops_create_sanction))
        .route("/v1/ops/community/sanctions/{id}", delete(ops_lift_sanction))
        .route("/v1/ops/community/chat-pauses/{id}", delete(ops_lift_chat_pause))
        .layer(DefaultBodyLimit::max(COMMUNITY_JSON_BODY_LIMIT));

    community.merge(image_uploads)
}

fn map_write_error(error: CommunityWriteError) -> ApiError {
    match error {
        CommunityWriteError::NotFound => ApiError::not_found(),
        CommunityWriteError::Forbidden(message) => ApiError::forbidden_action(message),
        CommunityWriteError::Sanctioned(reason) => ApiError::sanctioned(format!("활동이 제한되었습니다: {reason}")),
        CommunityWriteError::ChatPaused { reason, until_ms } => {
            let secs = kst_time(until_ms + 999).kst_time_of_day().secs();
            ApiError::chat_paused(format!("{} 채팅을 잠시 멈췄습니다. {:02}:{:02}:{:02}부터 다시 보낼 수 있습니다", reason.explanation(), secs / 3_600, secs / 60 % 60, secs % 60))
        }
        CommunityWriteError::Conflict(code, message) => ApiError::conflict(code, message),
        CommunityWriteError::Invalid(message) => ApiError::invalid_request(message),
        CommunityWriteError::Cooldown(wait_ms) => ApiError::too_many_requests_after(wait_ms),
        CommunityWriteError::Database(db) => ApiError::from(db),
    }
}

fn parse_optional_body<T: serde::de::DeserializeOwned + Default>(body: &Bytes) -> Result<T, ApiError> {
    if body.is_empty() {
        return Ok(T::default());
    }
    parse_body(body)
}

fn require_nickname(record: &SessionRecord) -> Result<String, ApiError> {
    let raw = record.chosen_nickname.as_deref().ok_or_else(ApiError::nickname_required)?;
    validate_nickname(raw).map_err(|_| ApiError::nickname_required())
}

async fn require_operator(state: &AppState, headers: &HeaderMap) -> Result<SessionRecord, ApiError> {
    let (_, record) = state.session(headers).await?;
    if !state.roles().is_operator(record.account) {
        return Err(ApiError::operator_forbidden());
    }
    Ok(record)
}

async fn update_nickname(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<UpdateNicknameResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let request: UpdateNicknameRequest = parse_body(&body)?;
    let clean = validate_nickname(&request.nickname).map_err(ApiError::invalid_request)?;
    state.store.set_chosen_nickname(session.account, clean.clone()).await?;
    Ok(Json(UpdateNicknameResponse { nickname: clean }))
}

async fn upload_image(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<ImageUploadResponse>), ApiError> {
    state.require_same_origin(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let content_type = headers.get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).ok_or_else(ApiError::unsupported_image_type)?;
    let format = ImageFormat::from_content_type(content_type).ok_or_else(ApiError::unsupported_image_type)?;
    let clean = sanitize_image(format, &body).map_err(|error| match error {
        ImageError::TooLarge => ApiError::payload_too_large("이미지는 5MiB 이하여야 합니다"),
        ImageError::Invalid(reason) => ApiError::invalid_request(reason),
    })?;
    let stored = store::store_image(&state.store, session.account, clean.format.mime(), clean.bytes, clean.width, clean.height, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    let url = format!("/v1/community/images/{}", stored.id);
    Ok((StatusCode::CREATED, Json(ImageUploadResponse { id: stored.id, mime: stored.mime, width: stored.width, height: stored.height, url })))
}

async fn get_image(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<Response, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let is_operator = state.roles().is_operator(session.account);
    let stored = store::load_image(&state.store, &id, is_operator).await?.ok_or_else(ApiError::not_found)?;
    let mime = HeaderValue::from_str(&stored.mime).map_err(|_| ApiError::internal())?;
    Ok((StatusCode::OK, [(CONTENT_TYPE, mime), (X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"))], stored.bytes).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PostsQuery {
    kind: Option<String>,
    feed: Option<String>,
    cat: Option<String>,
    symbol: Option<String>,
    q: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
}

async fn list_posts(State(state): Shared, Query(query): Query<PostsQuery>, headers: HeaderMap) -> Result<Json<PostListResponse>, ApiError> {
    let viewer = state.optional_session(&headers).await?.map(|(_, session)| session.account);
    if viewer.is_none()
        && let Err((now_ms, retry_at_ms)) = state.admit_read_limit(state.anonymous_subject(&headers), ReadClass::Shared)
    {
        return Err(ApiError::too_many_requests_after(retry_at_ms - now_ms));
    }
    Ok(Json(list_posts_page(&state, query, viewer).await?))
}

async fn list_posts_page(state: &AppState, query: PostsQuery, viewer: Option<AccountId>) -> Result<PostListResponse, ApiError> {
    let (kind, all_kinds) = match query.kind.as_deref() {
        None | Some("") => (None, false),
        Some("all") => (None, true),
        Some(raw) => (Some(PostKind::parse(raw).ok_or_else(|| ApiError::invalid_request("알 수 없는 글 종류입니다"))?), false),
    };
    let feed = match query.feed.as_deref() {
        None | Some("") => FeedSort::Latest,
        Some(raw) => FeedSort::parse(raw).ok_or_else(|| ApiError::invalid_request("알 수 없는 정렬 기준입니다"))?,
    };
    let category = match query.cat.as_deref() {
        None | Some("") | Some("all") => None,
        Some(raw) => Some(PostCategory::parse(raw).ok_or_else(|| ApiError::invalid_request("알 수 없는 게시판 분류입니다"))?),
    };
    let symbol = match query.symbol.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        None => None,
        Some(raw) => Some(validate_symbol(raw).map_err(ApiError::invalid_request)?),
    };
    let search = query.q.as_deref().map(str::trim).filter(|value| !value.is_empty()).map(|value| value.chars().take(100).collect());
    let filter = PostFilter {
        kind,
        all_kinds,
        feed,
        category,
        symbol,
        query: search,
        limit: query.limit.unwrap_or(20).clamp(1, 100),
        offset: query.offset.unwrap_or(0),
    };
    let page = store::list_posts(&state.store, viewer, &filter, &state.config.operator.accounts).await?;
    Ok(PostListResponse { notices: page.notices, posts: page.posts, total: page.total, has_more: page.has_more })
}

async fn create_post(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<CreatePostResponse>), ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let nickname = require_nickname(&session)?;
    let request: CreatePostRequest = parse_body(&body)?;
    let validated = validate_user_post(request.kind, request.category, &request.title, &request.body, &request.symbols, &request.image_ids)
        .map_err(ApiError::invalid_request)?;
    let is_operator = state.roles().is_operator(session.account);
    let created = store::create_post(&state.store, session.account, nickname, is_operator, validated, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    for event in created.live_events {
        state.live_hub.publish(event);
    }
    Ok((StatusCode::CREATED, Json(CreatePostResponse { post: created.post, disclaimer: DISCLAIMER })))
}

async fn get_post(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<Json<PostDetailResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let (post, comments) = store::get_post_detail(&state.store, session.account, &id, &state.config.operator.accounts)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(Json(PostDetailResponse { post, comments, disclaimer: DISCLAIMER }))
}

async fn delete_post(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let is_operator = state.roles().is_operator(session.account);
    store::delete_post(&state.store, session.account, is_operator, id).await.map_err(map_write_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn create_comment(State(state): Shared, Path(post_id): Path<String>, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<CreateCommentResponse>), ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let nickname = require_nickname(&session)?;
    let request: CreateCommentRequest = parse_body(&body)?;
    let clean_body = validate_comment_body(&request.body).map_err(ApiError::invalid_request)?;
    let is_operator = state.roles().is_operator(session.account);
    let created = store::create_comment(&state.store, session.account, nickname, is_operator, post_id, clean_body, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    if let Some(event) = created.live_event {
        state.live_hub.publish(event);
    }
    Ok((StatusCode::CREATED, Json(CreateCommentResponse { comment: created.comment })))
}

async fn delete_comment(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let is_operator = state.roles().is_operator(session.account);
    store::delete_comment(&state.store, session.account, is_operator, id).await.map_err(map_write_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn toggle_vote(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<Json<VoteResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let (voted, vote_count) = store::toggle_vote(&state.store, session.account, id, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok(Json(VoteResponse { voted, vote_count }))
}

async fn create_report(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<CreateReportResponse>), ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let request: CreateReportRequest = parse_body(&body)?;
    let clean_reason = validate_report_reason(&request.reason).map_err(ApiError::invalid_request)?;
    let target_id = request.target_id.trim().to_owned();
    if target_id.is_empty() {
        return Err(ApiError::invalid_request("신고 대상이 비어 있습니다"));
    }
    let created = store::create_report(&state.store, session.account, request.target_kind, target_id, clean_reason, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok((StatusCode::CREATED, Json(CreateReportResponse { id: created.id, report_count: created.report_count, folded: created.folded })))
}

async fn list_mutes(State(state): Shared, headers: HeaderMap) -> Result<Json<MuteListResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let mutes = store::list_mutes(&state.store, session.account, &state.config.operator.accounts).await?;
    Ok(Json(MuteListResponse { mutes }))
}

async fn get_profile(State(state): Shared, Path(account_id): Path<String>, headers: HeaderMap) -> Result<Json<CommunityProfileResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let target = AccountId::from_base64url(account_id.trim()).map_err(|_| ApiError::not_found())?;
    let profile = store::load_community_profile(&state.store, session.account, target, state.clock.now_ms(), &state.config.operator.accounts)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(Json(profile))
}

async fn get_my_level(State(state): Shared, headers: HeaderMap) -> Result<Json<MyLevelResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let level = store::load_my_level(&state.store, session.account, state.clock.now_ms(), &state.config.operator.accounts).await?;
    Ok(Json(level))
}

async fn add_mute(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let request: CreateMuteRequest = parse_body(&body)?;
    let target = AccountId::from_base64url(request.account_id.trim()).map_err(|_| ApiError::invalid_request("계정 식별자가 맞지 않습니다"))?;
    if target == session.account {
        return Err(ApiError::invalid_request("자기 자신은 차단할 수 없습니다"));
    }
    if state.roles().is_operator(target) {
        return Err(ApiError::invalid_request("운영자는 차단할 수 없습니다"));
    }
    store::add_mute(&state.store, session.account, target.to_base64url(), state.clock.now_ms()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_mute(State(state): Shared, Path(account_id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let target = AccountId::from_base64url(account_id.trim()).map_err(|_| ApiError::invalid_request("계정 식별자가 맞지 않습니다"))?;
    store::remove_mute(&state.store, session.account, target.to_base64url()).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChatQuery {
    limit: Option<usize>,
    before: Option<i64>,
}

async fn list_chat(State(state): Shared, Query(query): Query<ChatQuery>, headers: HeaderMap) -> Result<Json<ChatListResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let messages = store::list_chat(&state.store, session.account, limit, query.before, state.clock.now_ms(), &state.config.operator.accounts).await?;
    Ok(Json(ChatListResponse { messages, online_count: state.live_hub.online_count() }))
}

async fn send_chat(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<SendChatResponse>), ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let nickname = require_nickname(&session)?;
    let request: SendChatRequest = parse_body(&body)?;
    let clean_body = validate_chat_body(&request.body, request.image_id.is_some()).map_err(ApiError::invalid_request)?;
    let mentions = validate_mentions(&clean_body, &request.mentions).map_err(ApiError::invalid_request)?;
    let is_operator = state.roles().is_operator(session.account);
    let now_ms = state.clock.now_ms();
    let outgoing = OutgoingChat { body: clean_body, mentions, reply_to_id: request.reply_to_id, image_id: request.image_id };
    let created = store::send_chat(&state.store, session.account, nickname, is_operator, outgoing, now_ms)
        .await
        .map_err(map_write_error)?;
    let event_id = created.live_event.id;
    state.live_hub.publish(created.live_event);
    let message = store::get_chat_message_for_viewer(&state.store, created.id, session.account, now_ms, &state.config.operator.accounts)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok((StatusCode::CREATED, Json(SendChatResponse { message, event_id })))
}

async fn list_chat_calls(State(state): Shared, headers: HeaderMap) -> Result<Json<ChatCallsResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let unseen_ids = store::list_unseen_calls(&state.store, session.account, state.clock.now_ms()).await?;
    Ok(Json(ChatCallsResponse { unseen_ids }))
}

async fn mark_chat_calls_seen(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let request: MarkChatCallsSeenRequest = parse_body(&body)?;
    if let Some(event) = store::mark_calls_seen(&state.store, session.account, request.ids, state.clock.now_ms()).await? {
        state.live_hub.publish(event);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn toggle_chat_vote(State(state): Shared, Path(id): Path<i64>, headers: HeaderMap) -> Result<Json<VoteResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let outcome = store::toggle_chat_vote(&state.store, session.account, id, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    state.live_hub.publish(outcome.live_event);
    Ok(Json(VoteResponse { voted: outcome.voted, vote_count: outcome.vote_count }))
}

async fn delete_chat(State(state): Shared, Path(id): Path<i64>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let is_operator = state.roles().is_operator(session.account);
    let live_event = store::delete_chat(&state.store, session.account, is_operator, session.device_key.map(|key| key.fingerprint()), id, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    state.live_hub.publish(live_event);
    Ok(StatusCode::NO_CONTENT)
}

async fn get_inbox(State(state): Shared, headers: HeaderMap) -> Result<Json<InboxResponse>, ApiError> {
    let (_, session) = state.session(&headers).await?;
    let page = store::get_inbox(&state.store, session.account, state.clock.now_ms()).await?;
    Ok(Json(InboxResponse {
        broadcasts: page.broadcasts,
        important_banner: page.important_banner,
        notifications: page.notifications,
        unread_count: page.unread_count,
    }))
}

async fn mark_inbox_read(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let request: MarkInboxReadRequest = parse_optional_body(&body)?;
    store::mark_inbox_read(&state.store, session.account, request.ids, request.broadcast_ids, request.all, state.clock.now_ms()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn dismiss_broadcast(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let live_event = store::dismiss_broadcast(&state.store, session.account, id, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    state.live_hub.publish(live_event);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ChatLiveRef {
    id: i64,
}

fn parse_chat_event_id(payload: &str) -> Option<i64> {
    serde_json::from_str::<ChatLiveRef>(payload).ok().map(|item| item.id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LiveQuery {
    last_event_id: Option<i64>,
    symbol: Option<String>,
}

struct LiveStreamState {
    state: Arc<AppState>,
    session: String,
    account: AccountId,
    account_key: String,
    guard: ConnectionGuard,
    receiver: tokio::sync::broadcast::Receiver<LiveRecord>,
    recheck: tokio::time::Interval,
    pending: VecDeque<LiveRecord>,
    last_id: i64,
    replay_more: bool,
    ready_sent: bool,
    shutdown: tokio::sync::watch::Receiver<bool>,
}

enum LiveWake {
    Record(Result<LiveRecord, RecvError>),
    Recheck,
    Stop,
}

async fn wait_stop(shutdown: &mut tokio::sync::watch::Receiver<bool>) {
    if shutdown.wait_for(|stop| *stop).await.is_err() {
        std::future::pending::<()>().await;
    }
}

async fn next_live_wake(
    receiver: &mut tokio::sync::broadcast::Receiver<LiveRecord>,
    recheck: &mut tokio::time::Interval,
    shutdown: &mut tokio::sync::watch::Receiver<bool>,
) -> LiveWake {
    tokio::select! {
        biased;
        () = wait_stop(shutdown) => LiveWake::Stop,
        _ = recheck.tick() => LiveWake::Recheck,
        signal = receiver.recv() => LiveWake::Record(signal),
    }
}

impl LiveStreamState {
    async fn session_alive(&self) -> bool {
        matches!(self.state.store.touch_session(&self.session, self.state.clock.now_secs()).await, Ok(Some(record)) if record.account == self.account)
    }

    fn should_deliver(&self, record: &LiveRecord) -> bool {
        if let Some(target) = record.target_account.as_deref()
            && target != self.account_key
        {
            return false;
        }
        if record.kind == "symbol_note"
            && let Some(symbol) = record.symbol.as_deref()
            && self.state.live_hub.focus_symbol(self.guard.id()).as_deref() != Some(symbol)
        {
            return false;
        }
        true
    }

    async fn catch_up(&mut self) -> Result<(), sqlx::Error> {
        let focus = self.state.live_hub.focus_symbol(self.guard.id());
        let missed = store::live_events_after(&self.state.store, self.account, self.last_id, focus.as_deref(), LIVE_REPLAY_LIMIT).await?;
        self.replay_more = (missed.len() as i64) >= LIVE_REPLAY_LIMIT;
        self.pending.extend(missed);
        Ok(())
    }

    async fn next(mut self) -> Option<(Result<Event, Infallible>, LiveStreamState)> {
        loop {
            if *self.shutdown.borrow() {
                return None;
            }
            if !self.ready_sent {
                self.ready_sent = true;
                let payload = serde_json::json!({
                    "connectionId": self.guard.id(),
                    "onlineCount": self.state.live_hub.online_count(),
                })
                .to_string();
                let event = Event::default().event("ready").data(payload);
                return Some((Ok(event), self));
            }
            if let Some(record) = self.pending.pop_front() {
                if record.id <= self.last_id {
                    continue;
                }
                self.last_id = record.id;
                if !self.should_deliver(&record) {
                    continue;
                }
                let payload = if record.kind == "chat" {
                    let Some(chat_id) = parse_chat_event_id(&record.payload) else {
                        continue;
                    };
                    let projected = match store::get_chat_message_for_viewer(
                        &self.state.store,
                        chat_id,
                        self.account,
                        self.state.clock.now_ms(),
                        &self.state.config.operator.accounts,
                    )
                    .await
                    {
                        Ok(Some(view)) => view,
                        Ok(None) => continue,
                        Err(_) => return None,
                    };
                    let Ok(serialized) = serde_json::to_string(&projected) else {
                        continue;
                    };
                    serialized
                } else {
                    record.payload
                };
                let event = Event::default().id(record.id.to_string()).event(record.kind).data(payload);
                return Some((Ok(event), self));
            }
            if self.replay_more {
                if self.catch_up().await.is_err() {
                    return None;
                }
                continue;
            }
            match next_live_wake(&mut self.receiver, &mut self.recheck, &mut self.shutdown).await {
                LiveWake::Stop => return None,
                LiveWake::Recheck => {
                    if !self.session_alive().await {
                        return None;
                    }
                }
                LiveWake::Record(Ok(record)) => {
                    if record.id <= self.last_id {
                        continue;
                    }
                    if record.id > self.last_id + 1 {
                        if self.catch_up().await.is_err() {
                            return None;
                        }
                        if !self.replay_more && self.pending.back().is_none_or(|last| last.id < record.id) {
                            self.pending.push_back(record);
                        }
                    } else {
                        self.pending.push_back(record);
                    }
                }
                LiveWake::Record(Err(RecvError::Lagged(_))) => {
                    if self.catch_up().await.is_err() {
                        return None;
                    }
                }
                LiveWake::Record(Err(RecvError::Closed)) => return None,
            }
        }
    }
}

async fn live_stream(State(state): Shared, Query(query): Query<LiveQuery>, headers: HeaderMap) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let (token, session) = state.session(&headers).await?;
    let initial_symbol = match query.symbol.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        None => None,
        Some(raw) => Some(validate_symbol(raw).map_err(ApiError::invalid_request)?),
    };
    let header_last_id = headers.get("last-event-id").and_then(|value| value.to_str().ok()).and_then(|value| value.trim().parse::<i64>().ok());
    let resume_from = header_last_id.or(query.last_event_id);

    let receiver = state.live_hub.subscribe();
    let guard = state.live_hub.register_connection(session.account, initial_symbol.clone());
    let mut pending = VecDeque::new();
    let (last_id, replay_more) = if let Some(after_id) = resume_from {
        let missed = store::live_events_after(&state.store, session.account, after_id, initial_symbol.as_deref(), LIVE_REPLAY_LIMIT).await?;
        let more = (missed.len() as i64) >= LIVE_REPLAY_LIMIT;
        pending.extend(missed);
        (after_id, more)
    } else {
        (store::max_live_event_id(&state.store).await?, false)
    };

    let mut recheck = tokio::time::interval_at(tokio::time::Instant::now() + LIVE_SESSION_RECHECK, LIVE_SESSION_RECHECK);
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    let stream_state = LiveStreamState {
        state: state.clone(),
        session: token,
        account: session.account,
        account_key: session.account.to_base64url(),
        guard,
        receiver,
        recheck,
        pending,
        last_id,
        replay_more,
        ready_sent: false,
        shutdown: state.shutdown.clone(),
    };
    Ok(Sse::new(futures_util::stream::unfold(stream_state, LiveStreamState::next)).keep_alive(KeepAlive::default()))
}

async fn live_focus(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let (_, session) = state.session(&headers).await?;
    let request: LiveFocusRequest = parse_body(&body)?;
    let symbol = match request.symbol.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        None => None,
        Some(raw) => Some(validate_symbol(raw).map_err(ApiError::invalid_request)?),
    };
    if !state.live_hub.set_focus(session.account, &request.connection_id, symbol) {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn ops_list_broadcasts(State(state): Shared, headers: HeaderMap) -> Result<Json<BroadcastListResponse>, ApiError> {
    let _ = require_operator(&state, &headers).await?;
    let broadcasts = store::list_ops_broadcasts(&state.store).await?;
    Ok(Json(BroadcastListResponse { broadcasts }))
}

async fn ops_create_broadcast(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<BroadcastResponse>), ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    let request: CreateBroadcastRequest = parse_body(&body)?;
    let (title, clean_body) = validate_broadcast_content(&request.title, &request.body).map_err(ApiError::invalid_request)?;
    let now_ms = state.clock.now_ms();
    let max_until_ms = now_ms + MAX_BROADCAST_HOURS * 3_600_000;
    let visible_until_ms = match request.visible_until_ms {
        Some(until) => {
            if until <= now_ms {
                return Err(ApiError::invalid_request("노출 종료 시각은 현재보다 뒤여야 합니다"));
            }
            if until > max_until_ms {
                return Err(ApiError::invalid_request("노출 종료 시각은 최대 90일 이내여야 합니다"));
            }
            until
        }
        None => {
            let hours = request.visible_hours.unwrap_or(DEFAULT_BROADCAST_HOURS).clamp(1, MAX_BROADCAST_HOURS);
            now_ms + hours * 3_600_000
        }
    };
    let operator_name = session.chosen_nickname.clone().unwrap_or_else(|| "운영".to_owned());
    let created = store::create_broadcast(
        &state.store,
        session.account,
        operator_name,
        session.device_key.map(|key| key.fingerprint()),
        request.kind,
        request.severity,
        title,
        clean_body,
        visible_until_ms,
        now_ms,
    )
    .await?;
    state.live_hub.publish(created.live_event);
    Ok((StatusCode::CREATED, Json(BroadcastResponse { broadcast: created.broadcast })))
}

async fn ops_retract_broadcast(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<Json<BroadcastResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    let retracted = store::retract_broadcast(&state.store, session.account, session.device_key.map(|key| key.fingerprint()), id, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    state.live_hub.publish(retracted.live_event);
    Ok(Json(BroadcastResponse { broadcast: retracted.broadcast }))
}

async fn ops_list_reports(State(state): Shared, headers: HeaderMap) -> Result<Json<OpsReportsResponse>, ApiError> {
    let _ = require_operator(&state, &headers).await?;
    let (reports, symbol_spikes) = store::list_ops_reports(&state.store, state.clock.now_ms()).await?;
    Ok(Json(OpsReportsResponse { reports, symbol_spikes }))
}

async fn ops_pick_post(State(state): Shared, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> Result<Json<PickPostResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    let request: PickPostRequest = parse_optional_body(&body)?;
    let outcome = store::set_editor_pick(&state.store, session.account, id, request.pick, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    if let Some(event) = outcome.live_event {
        state.live_hub.publish(event);
    }
    Ok(Json(PickPostResponse { editor_pick: outcome.editor_pick }))
}

async fn ops_hide_post(State(state): Shared, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> Result<Json<HidePostResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    let request: HidePostRequest = parse_optional_body(&body)?;
    let hidden = request.hidden.unwrap_or(true);
    let outcome = store::hide_post(&state.store, session.account, id, hidden, request.reason, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok(Json(HidePostResponse { hidden: outcome.hidden, hidden_reason: outcome.hidden_reason }))
}

async fn ops_hide_comment(State(state): Shared, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> Result<Json<HidePostResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    let request: HidePostRequest = parse_optional_body(&body)?;
    let hidden = request.hidden.unwrap_or(true);
    let outcome = store::hide_comment(&state.store, session.account, id, hidden, request.reason, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok(Json(HidePostResponse { hidden: outcome.hidden, hidden_reason: outcome.hidden_reason }))
}

async fn ops_resolve_reports(State(state): Shared, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> Result<Json<ResolveReportsResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    let request: ResolveReportsRequest = parse_optional_body(&body)?;
    let folded = store::resolve_post_reports(&state.store, session.account, id, request.keep_folded, state.clock.now_ms())
        .await
        .map_err(map_write_error)?;
    Ok(Json(ResolveReportsResponse { folded }))
}

async fn ops_resolve_comment_reports(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    store::resolve_comment_reports(&state.store, session.account, id, state.clock.now_ms()).await.map_err(map_write_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn ops_resolve_chat_reports(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    store::resolve_chat_reports(&state.store, session.account, id, state.clock.now_ms()).await.map_err(map_write_error)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OpsChatQuery {
    limit: Option<usize>,
    before: Option<i64>,
    q: Option<String>,
}

async fn ops_list_chat(State(state): Shared, Query(query): Query<OpsChatQuery>, headers: HeaderMap) -> Result<Json<OpsChatListResponse>, ApiError> {
    let session = require_operator(&state, &headers).await?;
    let filter = OpsChatFilter {
        limit: query.limit.unwrap_or(50).clamp(1, 200),
        before: query.before,
        text: query.q.map(|text| text.trim().to_owned()).filter(|text| !text.is_empty()),
    };
    Ok(Json(store::list_ops_chat(&state.store, session.account, filter, state.clock.now_ms(), &state.config.operator.accounts).await?))
}

async fn ops_get_chat(State(state): Shared, Path(id): Path<i64>, headers: HeaderMap) -> Result<Json<OpsChatDetailResponse>, ApiError> {
    let session = require_operator(&state, &headers).await?;
    store::get_ops_chat(&state.store, session.account, id, state.clock.now_ms(), &state.config.operator.accounts)
        .await?
        .map(Json)
        .ok_or_else(ApiError::not_found)
}

fn checked_scope(scope: ChatEraseScope) -> Result<ChatEraseScope, ApiError> {
    validate_chat_erase_scope(&scope).map_err(ApiError::invalid_request)?;
    Ok(scope)
}

async fn ops_count_chat(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<CountChatResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let _ = require_operator(&state, &headers).await?;
    let request: CountChatRequest = parse_body(&body)?;
    let scope = checked_scope(request.scope)?;
    Ok(Json(store::count_erasable_chats(&state.store, scope, state.clock.now_ms()).await?))
}

async fn ops_erase_chat(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<Json<EraseChatResponse>, ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    let request: EraseChatRequest = parse_body(&body)?;
    let scope = checked_scope(request.scope)?;
    let now_ms = state.clock.now_ms();
    if request.as_of_ms > now_ms {
        return Err(ApiError::invalid_request("기준 시각이 맞지 않습니다"));
    }
    let erased = store::erase_chats(&state.store, session.account, session.device_key.map(|key| key.fingerprint()), scope, request.as_of_ms, now_ms).await?;
    if let Some(event) = erased.live_event {
        state.live_hub.publish(event);
    }
    Ok(Json(EraseChatResponse { erased: erased.count }))
}

async fn ops_list_sanctions(State(state): Shared, headers: HeaderMap) -> Result<Json<SanctionListResponse>, ApiError> {
    let _ = require_operator(&state, &headers).await?;
    let now_ms = state.clock.now_ms();
    let sanctions = store::list_sanctions(&state.store, now_ms).await?;
    let chat_pauses = store::list_chat_pauses(&state.store, now_ms).await?;
    Ok(Json(SanctionListResponse { sanctions, chat_pauses }))
}

async fn ops_lift_chat_pause(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let _ = require_operator(&state, &headers).await?;
    store::lift_chat_pause(&state.store, id, state.clock.now_ms()).await.map_err(map_write_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn ops_create_sanction(State(state): Shared, headers: HeaderMap, body: Bytes) -> Result<(StatusCode, Json<SanctionResponse>), ApiError> {
    state.require_same_origin_json(&headers)?;
    let session = require_operator(&state, &headers).await?;
    let request: CreateSanctionRequest = parse_body(&body)?;
    let target = AccountId::from_base64url(request.account_id.trim()).map_err(|_| ApiError::invalid_request("계정 식별자가 맞지 않습니다"))?;
    if target == session.account {
        return Err(ApiError::invalid_request("자기 자신은 제재할 수 없습니다"));
    }
    let clean_reason = validate_sanction_reason(&request.reason).map_err(ApiError::invalid_request)?;
    let sanction = store::create_sanction(&state.store, session.account, target.to_base64url(), request.duration, clean_reason, state.clock.now_ms()).await?;
    Ok((StatusCode::CREATED, Json(SanctionResponse { sanction })))
}

async fn ops_lift_sanction(State(state): Shared, Path(id): Path<String>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    state.require_same_origin_json(&headers)?;
    let _ = require_operator(&state, &headers).await?;
    store::lift_sanction(&state.store, id, state.clock.now_ms()).await.map_err(map_write_error)?;
    Ok(StatusCode::NO_CONTENT)
}
