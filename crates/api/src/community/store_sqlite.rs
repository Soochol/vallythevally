use super::live::LiveRecord;
use super::model::{
    BroadcastKind, BroadcastSeverity, BroadcastView, ChatMessageView, CommentView, FeedSort, InboxItemView, PostCategory, PostImageView, PostKind, PostView, ReportItemView, ReportTargetKind,
    SanctionDuration, SanctionView, SymbolSpikeView,
};
use super::policy::{
    CHAT_COOLDOWN_MS, CHAT_RETENTION_MS, CHAT_SELF_DELETE_WINDOW_MS, PINNED_NOTICE_LIMIT, REPORT_AUTO_FOLD_THRESHOLD, ValidatedPost,
};
use crate::secrets::random_string;
use crate::store::{Store, Verdict, append_audit_in, encode_error};
use contract::audit::AuditEvent;
use contract::device::DeviceKeyFingerprint;
use contract::ticket::AccountId;
use sqlx::{QueryBuilder, Row, Sqlite, SqliteConnection};
use std::collections::{HashMap, HashSet};

const REPORT_SPIKE_WINDOW_MS: i64 = 3_600_000;
const REPORT_SPIKE_MIN_POSTS: i64 = 3;

#[derive(Debug, Clone)]
pub(crate) struct StoredImage {
    pub(crate) id: String,
    pub(crate) mime: String,
    pub(crate) bytes: Vec<u8>,
    pub(crate) width: i64,
    pub(crate) height: i64,
}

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

pub(crate) struct PostListPage {
    pub(crate) notices: Vec<PostView>,
    pub(crate) posts: Vec<PostView>,
    pub(crate) total: i64,
    pub(crate) has_more: bool,
}

pub(crate) enum CommunityWriteError {
    NotFound,
    Forbidden(&'static str),
    Sanctioned(String),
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

pub(crate) struct CreatedPost {
    pub(crate) post: PostView,
    pub(crate) live_events: Vec<LiveRecord>,
}

pub(crate) struct CreatedComment {
    pub(crate) comment: CommentView,
    pub(crate) live_event: Option<LiveRecord>,
}

pub(crate) struct CreatedReport {
    pub(crate) id: String,
    pub(crate) report_count: i64,
    pub(crate) folded: bool,
}

pub(crate) struct CreatedChat {
    pub(crate) message: ChatMessageView,
    pub(crate) live_event: LiveRecord,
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

pub(crate) struct InboxPage {
    pub(crate) broadcasts: Vec<BroadcastView>,
    pub(crate) important_banner: Option<BroadcastView>,
    pub(crate) notifications: Vec<InboxItemView>,
    pub(crate) unread_count: i64,
}

struct PostRow {
    id: String,
    kind: PostKind,
    category: PostCategory,
    title: String,
    body: String,
    author_account: Option<String>,
    author_name_snapshot: String,
    pinned_notice: bool,
    editor_pick: bool,
    hidden: bool,
    hidden_reason: Option<String>,
    auto_folded: bool,
    vote_count: i64,
    comment_count: i64,
    report_count: i64,
    created_at_ms: i64,
    updated_at_ms: i64,
}

fn is_operator_key(operators: &HashSet<AccountId>, key: Option<&str>) -> bool {
    key.and_then(|raw| AccountId::from_base64url(raw).ok()).is_some_and(|account| operators.contains(&account))
}

fn new_id(prefix: &str) -> String {
    format!("{prefix}_{}", random_string(18))
}

async fn active_sanction_in(connection: &mut SqliteConnection, account_key: &str, now_ms: i64) -> Result<Option<String>, sqlx::Error> {
    let row: Option<(String, Option<i64>)> = sqlx::query_as(
        "SELECT reason, expires_at_ms FROM community_sanctions WHERE account_id = $1 AND lifted_at_ms IS NULL AND (expires_at_ms IS NULL OR expires_at_ms > $2) ORDER BY created_at_ms DESC LIMIT 1",
    )
    .bind(account_key)
    .bind(now_ms)
    .fetch_optional(&mut *connection)
    .await?;
    Ok(row.map(|(reason, _)| reason))
}

async fn insert_live_event_in(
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

fn post_row_from_sqlite(row: &sqlx::sqlite::SqliteRow) -> Result<PostRow, sqlx::Error> {
    let kind_text: String = row.try_get("kind")?;
    let category_text: String = row.try_get("category")?;
    let kind = PostKind::parse(&kind_text).ok_or_else(|| sqlx::Error::Decode(format!("unknown post kind {kind_text}").into()))?;
    let category = PostCategory::parse(&category_text).ok_or_else(|| sqlx::Error::Decode(format!("unknown post category {category_text}").into()))?;
    Ok(PostRow {
        id: row.try_get("id")?,
        kind,
        category,
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        author_account: row.try_get("author_account")?,
        author_name_snapshot: row.try_get("author_name_snapshot")?,
        pinned_notice: row.try_get::<i64, _>("pinned_notice")? != 0,
        editor_pick: row.try_get::<i64, _>("editor_pick")? != 0,
        hidden: row.try_get::<i64, _>("hidden")? != 0,
        hidden_reason: row.try_get("hidden_reason")?,
        auto_folded: row.try_get::<i64, _>("auto_folded")? != 0,
        vote_count: row.try_get("vote_count")?,
        comment_count: row.try_get("comment_count")?,
        report_count: row.try_get("report_count")?,
        created_at_ms: row.try_get("created_at_ms")?,
        updated_at_ms: row.try_get("updated_at_ms")?,
    })
}

async fn hydrate_posts(
    store: &Store,
    rows: Vec<PostRow>,
    viewer_key: &str,
    viewer_is_operator: bool,
    operators: &HashSet<AccountId>,
) -> Result<Vec<PostView>, sqlx::Error> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<String> = rows.iter().map(|row| row.id.clone()).collect();

    let mut symbols_by_post: HashMap<String, Vec<String>> = HashMap::new();
    let mut sym_qb = QueryBuilder::<Sqlite>::new("SELECT post_id, symbol FROM community_post_symbols WHERE post_id IN (");
    let mut sep = sym_qb.separated(", ");
    for id in &ids {
        sep.push_bind(id);
    }
    sym_qb.push(") ORDER BY post_id, ord ASC");
    for row in sym_qb.build().fetch_all(&store.readers).await? {
        let post_id: String = row.try_get("post_id")?;
        let symbol: String = row.try_get("symbol")?;
        symbols_by_post.entry(post_id).or_default().push(symbol);
    }

    let mut images_by_post: HashMap<String, Vec<PostImageView>> = HashMap::new();
    let mut img_qb = QueryBuilder::<Sqlite>::new(
        "SELECT pi.post_id, i.id, i.mime, i.width, i.height FROM community_post_images pi JOIN community_images i ON i.id = pi.image_id WHERE pi.post_id IN (",
    );
    let mut sep = img_qb.separated(", ");
    for id in &ids {
        sep.push_bind(id);
    }
    img_qb.push(") ORDER BY pi.post_id, pi.ord ASC");
    for row in img_qb.build().fetch_all(&store.readers).await? {
        let post_id: String = row.try_get("post_id")?;
        let image_id: String = row.try_get("id")?;
        images_by_post.entry(post_id).or_default().push(PostImageView {
            url: format!("/v1/community/images/{image_id}"),
            id: image_id,
            mime: row.try_get("mime")?,
            width: row.try_get("width")?,
            height: row.try_get("height")?,
        });
    }

    let mut voted_posts: HashSet<String> = HashSet::new();
    let mut vote_qb = QueryBuilder::<Sqlite>::new("SELECT post_id FROM community_votes WHERE account_id = ");
    vote_qb.push_bind(viewer_key);
    vote_qb.push(" AND post_id IN (");
    let mut sep = vote_qb.separated(", ");
    for id in &ids {
        sep.push_bind(id);
    }
    vote_qb.push(")");
    for row in vote_qb.build().fetch_all(&store.readers).await? {
        voted_posts.insert(row.try_get("post_id")?);
    }

    Ok(rows
        .into_iter()
        .map(|row| {
            let redact = row.auto_folded && !viewer_is_operator;
            let author_is_operator = is_operator_key(operators, row.author_account.as_deref());
            let is_mine = row.author_account.as_deref() == Some(viewer_key);
            let symbols = symbols_by_post.remove(&row.id).unwrap_or_default();
            let images = if redact { Vec::new() } else { images_by_post.remove(&row.id).unwrap_or_default() };
            let voted = voted_posts.contains(&row.id);
            PostView {
                id: row.id,
                kind: row.kind,
                category: row.category,
                title: row.title,
                body: if redact { String::new() } else { row.body },
                symbols,
                images,
                author_account: row.author_account,
                author_name: row.author_name_snapshot,
                author_is_operator,
                is_mine,
                pinned_notice: row.pinned_notice,
                editor_pick: row.editor_pick,
                hidden: row.hidden,
                hidden_reason: row.hidden_reason,
                folded: row.auto_folded,
                vote_count: row.vote_count,
                voted,
                comment_count: row.comment_count,
                report_count: row.report_count,
                created_at_ms: row.created_at_ms,
                updated_at_ms: row.updated_at_ms,
            }
        })
        .collect())
}

fn broadcast_from_row(row: &sqlx::sqlite::SqliteRow, dismissed: bool, read: bool) -> Result<BroadcastView, sqlx::Error> {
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

fn push_post_filters(qb: &mut QueryBuilder<Sqlite>, filter: &PostFilter, viewer_key: &str, viewer_is_operator: bool) {
    qb.push(" WHERE 1 = 1");
    if !viewer_is_operator {
        qb.push(" AND p.hidden = 0");
        qb.push(" AND (p.author_account IS NULL OR p.kind = 'notice' OR NOT EXISTS (SELECT 1 FROM community_mutes m WHERE m.account_id = ");
        qb.push_bind(viewer_key.to_owned());
        qb.push(" AND m.muted_account_id = p.author_account))");
    }
    if let Some(kind) = filter.kind {
        qb.push(" AND p.kind = ");
        qb.push_bind(kind.as_str());
    } else if filter.all_kinds || filter.symbol.is_some() {
        qb.push(" AND p.kind IN ('analysis', 'symbol_note')");
    } else {
        qb.push(" AND p.kind = 'analysis'");
    }
    if let Some(category) = filter.category {
        qb.push(" AND p.category = ");
        qb.push_bind(category.as_str());
    }
    if filter.feed == FeedSort::Picked {
        qb.push(" AND p.editor_pick = 1");
    }
    if let Some(symbol) = filter.symbol.as_deref() {
        qb.push(" AND EXISTS (SELECT 1 FROM community_post_symbols ps WHERE ps.post_id = p.id AND ps.symbol = ");
        qb.push_bind(symbol.to_owned());
        qb.push(")");
    }
    if let Some(query) = filter.query.as_deref() {
        let pattern = format!("%{query}%");
        qb.push(" AND (p.title LIKE ");
        qb.push_bind(pattern.clone());
        qb.push(" OR p.body LIKE ");
        qb.push_bind(pattern);
        qb.push(")");
    }
}

pub(crate) async fn store_image(
    store: &Store,
    owner: AccountId,
    mime: &'static str,
    bytes: Vec<u8>,
    width: u32,
    height: u32,
    now_ms: i64,
) -> Result<StoredImage, sqlx::Error> {
    let id = new_id("img");
    let owner_key = owner.to_base64url();
    let width_i64 = i64::from(width);
    let height_i64 = i64::from(height);
    let id_clone = id.clone();
    let bytes_clone = bytes.clone();
    store
        .synced(move |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO community_images (id, owner_account, mime, bytes, width, height, created_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7)")
                    .bind(&id_clone)
                    .bind(&owner_key)
                    .bind(mime)
                    .bind(&bytes_clone)
                    .bind(width_i64)
                    .bind(height_i64)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(()))
            })
        })
        .await?;
    Ok(StoredImage { id, mime: mime.to_owned(), bytes, width: width_i64, height: height_i64 })
}

pub(crate) async fn load_image(store: &Store, id: &str) -> Result<Option<StoredImage>, sqlx::Error> {
    let row = sqlx::query("SELECT id, mime, bytes, width, height FROM community_images WHERE id = $1").bind(id).fetch_optional(&store.readers).await?;
    row.map(|row| {
        Ok(StoredImage {
            id: row.try_get("id")?,
            mime: row.try_get("mime")?,
            bytes: row.try_get("bytes")?,
            width: row.try_get("width")?,
            height: row.try_get("height")?,
        })
    })
    .transpose()
}

pub(crate) async fn list_posts(
    store: &Store,
    viewer: AccountId,
    filter: &PostFilter,
    operators: &HashSet<AccountId>,
) -> Result<PostListPage, sqlx::Error> {
    let viewer_key = viewer.to_base64url();
    let viewer_is_operator = operators.contains(&viewer);

    let notice_rows = sqlx::query(
        "SELECT id, kind, category, title, body, author_account, author_name_snapshot, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, vote_count, comment_count, report_count, created_at_ms, updated_at_ms FROM community_posts WHERE kind = 'notice' AND pinned_notice = 1 AND hidden = 0 ORDER BY created_at_ms DESC, rowid DESC LIMIT $1",
    )
    .bind(PINNED_NOTICE_LIMIT)
    .fetch_all(&store.readers)
    .await?
    .iter()
    .map(post_row_from_sqlite)
    .collect::<Result<Vec<_>, _>>()?;

    let mut count_qb = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM community_posts p");
    push_post_filters(&mut count_qb, filter, &viewer_key, viewer_is_operator);
    let total: i64 = count_qb.build_query_scalar().fetch_one(&store.readers).await?;

    let mut select_qb = QueryBuilder::<Sqlite>::new(
        "SELECT p.id, p.kind, p.category, p.title, p.body, p.author_account, p.author_name_snapshot, p.pinned_notice, p.editor_pick, p.hidden, p.hidden_reason, p.auto_folded, p.vote_count, p.comment_count, p.report_count, p.created_at_ms, p.updated_at_ms FROM community_posts p",
    );
    push_post_filters(&mut select_qb, filter, &viewer_key, viewer_is_operator);
    match filter.feed {
        FeedSort::Latest | FeedSort::Picked => select_qb.push(" ORDER BY p.created_at_ms DESC, p.rowid DESC"),
        FeedSort::Popular => select_qb.push(" ORDER BY p.vote_count DESC, p.comment_count DESC, p.created_at_ms DESC"),
    };
    select_qb.push(" LIMIT ");
    select_qb.push_bind(i64::try_from(filter.limit).unwrap_or(20));
    select_qb.push(" OFFSET ");
    select_qb.push_bind(i64::try_from(filter.offset).unwrap_or(0));

    let post_rows = select_qb
        .build()
        .fetch_all(&store.readers)
        .await?
        .iter()
        .map(post_row_from_sqlite)
        .collect::<Result<Vec<_>, _>>()?;

    let notices = hydrate_posts(store, notice_rows, &viewer_key, viewer_is_operator, operators).await?;
    let posts = hydrate_posts(store, post_rows, &viewer_key, viewer_is_operator, operators).await?;
    let has_more = (filter.offset as i64) + (posts.len() as i64) < total;
    Ok(PostListPage { notices, posts, total, has_more })
}

pub(crate) async fn create_post(
    store: &Store,
    author: AccountId,
    author_name: String,
    author_is_operator: bool,
    validated: ValidatedPost,
    now_ms: i64,
) -> Result<CreatedPost, CommunityWriteError> {
    let post_id = new_id("post");
    let author_key = author.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                if let Some(reason) = active_sanction_in(connection, &author_key, now_ms).await? {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Sanctioned(reason))));
                }
                let mut images = Vec::with_capacity(validated.image_ids.len());
                for image_id in &validated.image_ids {
                    let row = sqlx::query("SELECT id, mime, width, height, owner_account FROM community_images WHERE id = $1")
                        .bind(image_id)
                        .fetch_optional(&mut *connection)
                        .await?;
                    let Some(row) = row else {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::Invalid("첨부할 이미지를 찾을 수 없습니다"))));
                    };
                    let owner: Option<String> = row.try_get("owner_account")?;
                    if owner.as_deref() != Some(author_key.as_str()) {
                        return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("본인이 올린 이미지만 첨부할 수 있습니다"))));
                    }
                    let id: String = row.try_get("id")?;
                    images.push(PostImageView {
                        url: format!("/v1/community/images/{id}"),
                        id,
                        mime: row.try_get("mime")?,
                        width: row.try_get("width")?,
                        height: row.try_get("height")?,
                    });
                }
                sqlx::query(
                    "INSERT INTO community_posts (id, kind, category, title, body, author_account, author_name_snapshot, author_is_operator, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, report_reviewed_at_ms, vote_count, comment_count, report_count, created_at_ms, updated_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, 0, NULL, 0, NULL, 0, 0, 0, $9, $9)",
                )
                .bind(&post_id)
                .bind(validated.kind.as_str())
                .bind(validated.category.as_str())
                .bind(&validated.title)
                .bind(&validated.body)
                .bind(&author_key)
                .bind(&author_name)
                .bind(i64::from(author_is_operator))
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                for (ord, symbol) in validated.symbols.iter().enumerate() {
                    sqlx::query("INSERT INTO community_post_symbols (post_id, symbol, ord) VALUES ($1, $2, $3)")
                        .bind(&post_id)
                        .bind(symbol)
                        .bind(i64::try_from(ord).unwrap_or(0))
                        .execute(&mut *connection)
                        .await?;
                }
                for (ord, image) in images.iter().enumerate() {
                    sqlx::query("INSERT INTO community_post_images (post_id, image_id, ord) VALUES ($1, $2, $3)")
                        .bind(&post_id)
                        .bind(&image.id)
                        .bind(i64::try_from(ord).unwrap_or(0))
                        .execute(&mut *connection)
                        .await?;
                }
                let post = PostView {
                    id: post_id,
                    kind: validated.kind,
                    category: validated.category,
                    title: validated.title,
                    body: validated.body,
                    symbols: validated.symbols,
                    images,
                    author_account: Some(author_key),
                    author_name,
                    author_is_operator,
                    is_mine: true,
                    pinned_notice: false,
                    editor_pick: false,
                    hidden: false,
                    hidden_reason: None,
                    folded: false,
                    vote_count: 0,
                    voted: false,
                    comment_count: 0,
                    report_count: 0,
                    created_at_ms: now_ms,
                    updated_at_ms: now_ms,
                };
                let mut live_events = Vec::new();
                if post.kind == PostKind::SymbolNote
                    && let Some(symbol) = post.symbols.first()
                {
                    let mut live_post = post.clone();
                    live_post.is_mine = false;
                    let payload = serde_json::to_string(&live_post).map_err(encode_error)?;
                    live_events.push(insert_live_event_in(connection, "symbol_note", None, Some(symbol), &payload, now_ms).await?);
                }
                Ok(Verdict::Commit(Ok(CreatedPost { post, live_events })))
            })
        })
        .await?
}

pub(crate) async fn get_post_detail(
    store: &Store,
    viewer: AccountId,
    post_id: &str,
    operators: &HashSet<AccountId>,
) -> Result<Option<(PostView, Vec<CommentView>)>, sqlx::Error> {
    let viewer_key = viewer.to_base64url();
    let viewer_is_operator = operators.contains(&viewer);
    let row = sqlx::query(
        "SELECT id, kind, category, title, body, author_account, author_name_snapshot, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, vote_count, comment_count, report_count, created_at_ms, updated_at_ms FROM community_posts WHERE id = $1",
    )
    .bind(post_id)
    .fetch_optional(&store.readers)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let post_row = post_row_from_sqlite(&row)?;
    if post_row.hidden && !viewer_is_operator {
        return Ok(None);
    }
    let mut posts = hydrate_posts(store, vec![post_row], &viewer_key, viewer_is_operator, operators).await?;
    let Some(post) = posts.pop() else { return Ok(None) };

    let comment_rows = if viewer_is_operator {
        sqlx::query(
            "SELECT id, post_id, body, author_account, author_name_snapshot, hidden, hidden_reason, created_at_ms FROM community_comments WHERE post_id = $1 ORDER BY created_at_ms ASC, rowid ASC",
        )
        .bind(post_id)
        .fetch_all(&store.readers)
        .await?
    } else {
        sqlx::query(
            "SELECT c.id, c.post_id, c.body, c.author_account, c.author_name_snapshot, c.hidden, c.hidden_reason, c.created_at_ms FROM community_comments c WHERE c.post_id = $1 AND c.hidden = 0 AND (c.author_account IS NULL OR NOT EXISTS (SELECT 1 FROM community_mutes m WHERE m.account_id = $2 AND m.muted_account_id = c.author_account)) ORDER BY c.created_at_ms ASC, c.rowid ASC",
        )
        .bind(post_id)
        .bind(&viewer_key)
        .fetch_all(&store.readers)
        .await?
    };

    let comments = comment_rows
        .into_iter()
        .map(|row| {
            let author_account: Option<String> = row.try_get("author_account")?;
            let author_is_operator = is_operator_key(operators, author_account.as_deref());
            let is_mine = author_account.as_deref() == Some(viewer_key.as_str());
            Ok(CommentView {
                id: row.try_get("id")?,
                post_id: row.try_get("post_id")?,
                body: row.try_get("body")?,
                author_account,
                author_name: row.try_get("author_name_snapshot")?,
                author_is_operator,
                is_mine,
                hidden: row.try_get::<i64, _>("hidden")? != 0,
                hidden_reason: row.try_get("hidden_reason")?,
                created_at_ms: row.try_get("created_at_ms")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;

    Ok(Some((post, comments)))
}

pub(crate) async fn delete_post(store: &Store, actor: AccountId, is_operator: bool, post_id: String) -> Result<(), CommunityWriteError> {
    let actor_key = actor.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let row: Option<(Option<String>,)> = sqlx::query_as("SELECT author_account FROM community_posts WHERE id = $1")
                    .bind(&post_id)
                    .fetch_optional(&mut *connection)
                    .await?;
                let Some((author_account,)) = row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                if !is_operator && author_account.as_deref() != Some(actor_key.as_str()) {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("본인 글만 삭제할 수 있습니다"))));
                }
                sqlx::query("DELETE FROM community_posts WHERE id = $1").bind(&post_id).execute(&mut *connection).await?;
                Ok(Verdict::Commit(Ok(())))
            })
        })
        .await?
}

pub(crate) async fn create_comment(
    store: &Store,
    author: AccountId,
    author_name: String,
    author_is_operator: bool,
    post_id: String,
    body: String,
    now_ms: i64,
) -> Result<CreatedComment, CommunityWriteError> {
    let comment_id = new_id("cmt");
    let author_key = author.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                if let Some(reason) = active_sanction_in(connection, &author_key, now_ms).await? {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Sanctioned(reason))));
                }
                let post_row: Option<(Option<String>, String, i64)> =
                    sqlx::query_as("SELECT author_account, title, hidden FROM community_posts WHERE id = $1")
                        .bind(&post_id)
                        .fetch_optional(&mut *connection)
                        .await?;
                let Some((post_author, post_title, hidden)) = post_row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                if hidden != 0 && !author_is_operator {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                sqlx::query(
                    "INSERT INTO community_comments (id, post_id, body, author_account, author_name_snapshot, author_is_operator, hidden, hidden_reason, created_at_ms) VALUES ($1, $2, $3, $4, $5, $6, 0, NULL, $7)",
                )
                .bind(&comment_id)
                .bind(&post_id)
                .bind(&body)
                .bind(&author_key)
                .bind(&author_name)
                .bind(i64::from(author_is_operator))
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                sqlx::query("UPDATE community_posts SET comment_count = comment_count + 1, updated_at_ms = $2 WHERE id = $1")
                    .bind(&post_id)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;

                let mut live_event = None;
                if let Some(target_account) = post_author.as_deref()
                    && target_account != author_key
                {
                    let inbox_id = new_id("inb");
                    let title = if post_title.is_empty() {
                        format!("{author_name}님이 종목 글에 댓글을 남겼습니다")
                    } else {
                        format!("{author_name}님이 \"{post_title}\" 글에 댓글을 남겼습니다")
                    };
                    let preview: String = body.chars().take(120).collect();
                    sqlx::query(
                        "INSERT INTO community_inbox_items (id, account_id, kind, title, body, ref_id, read_at_ms, created_at_ms) VALUES ($1, $2, 'reply', $3, $4, $5, NULL, $6)",
                    )
                    .bind(&inbox_id)
                    .bind(target_account)
                    .bind(&title)
                    .bind(&preview)
                    .bind(&post_id)
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?;
                    let item = InboxItemView {
                        id: inbox_id,
                        kind: "reply".to_owned(),
                        title,
                        body: preview,
                        ref_id: Some(post_id.clone()),
                        read_at_ms: None,
                        created_at_ms: now_ms,
                    };
                    let payload = serde_json::to_string(&item).map_err(encode_error)?;
                    live_event = Some(insert_live_event_in(connection, "inbox", Some(target_account), None, &payload, now_ms).await?);
                }

                let comment = CommentView {
                    id: comment_id,
                    post_id,
                    body,
                    author_account: Some(author_key),
                    author_name,
                    author_is_operator,
                    is_mine: true,
                    hidden: false,
                    hidden_reason: None,
                    created_at_ms: now_ms,
                };
                Ok(Verdict::Commit(Ok(CreatedComment { comment, live_event })))
            })
        })
        .await?
}

pub(crate) async fn delete_comment(store: &Store, actor: AccountId, is_operator: bool, comment_id: String) -> Result<(), CommunityWriteError> {
    let actor_key = actor.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let row: Option<(String, Option<String>)> = sqlx::query_as("SELECT post_id, author_account FROM community_comments WHERE id = $1")
                    .bind(&comment_id)
                    .fetch_optional(&mut *connection)
                    .await?;
                let Some((post_id, author_account)) = row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                if !is_operator && author_account.as_deref() != Some(actor_key.as_str()) {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("본인 댓글만 삭제할 수 있습니다"))));
                }
                sqlx::query("DELETE FROM community_comments WHERE id = $1").bind(&comment_id).execute(&mut *connection).await?;
                sqlx::query("UPDATE community_posts SET comment_count = MAX(0, comment_count - 1) WHERE id = $1")
                    .bind(&post_id)
                    .execute(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(Ok(())))
            })
        })
        .await?
}

pub(crate) async fn toggle_vote(store: &Store, account: AccountId, post_id: String, now_ms: i64) -> Result<(bool, i64), CommunityWriteError> {
    let account_key = account.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let post: Option<(i64, i64)> = sqlx::query_as("SELECT hidden, vote_count FROM community_posts WHERE id = $1")
                    .bind(&post_id)
                    .fetch_optional(&mut *connection)
                    .await?;
                let Some((hidden, _)) = post else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                if hidden != 0 {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                let removed = sqlx::query("DELETE FROM community_votes WHERE post_id = $1 AND account_id = $2")
                    .bind(&post_id)
                    .bind(&account_key)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                let voted = if removed == 1 {
                    sqlx::query("UPDATE community_posts SET vote_count = MAX(0, vote_count - 1) WHERE id = $1")
                        .bind(&post_id)
                        .execute(&mut *connection)
                        .await?;
                    false
                } else {
                    sqlx::query("INSERT INTO community_votes (post_id, account_id, created_at_ms) VALUES ($1, $2, $3)")
                        .bind(&post_id)
                        .bind(&account_key)
                        .bind(now_ms)
                        .execute(&mut *connection)
                        .await?;
                    sqlx::query("UPDATE community_posts SET vote_count = vote_count + 1 WHERE id = $1")
                        .bind(&post_id)
                        .execute(&mut *connection)
                        .await?;
                    true
                };
                let vote_count: i64 = sqlx::query_scalar("SELECT vote_count FROM community_posts WHERE id = $1")
                    .bind(&post_id)
                    .fetch_one(&mut *connection)
                    .await?;
                Ok(Verdict::Commit(Ok((voted, vote_count))))
            })
        })
        .await?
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
                let exists: bool = match target_kind {
                    ReportTargetKind::Post => {
                        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM community_posts WHERE id = $1)")
                            .bind(&target_id)
                            .fetch_one(&mut *connection)
                            .await?
                    }
                    ReportTargetKind::Comment => {
                        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM community_comments WHERE id = $1)")
                            .bind(&target_id)
                            .fetch_one(&mut *connection)
                            .await?
                    }
                    ReportTargetKind::Chat => {
                        let Ok(chat_id) = target_id.parse::<i64>() else {
                            return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                        };
                        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM community_chat_messages WHERE id = $1 AND deleted_at_ms IS NULL)")
                            .bind(chat_id)
                            .fetch_one(&mut *connection)
                            .await?
                    }
                };
                if !exists {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                let inserted = sqlx::query(
                    "INSERT INTO community_reports (id, target_kind, target_id, reporter_account, reason, status, created_at_ms, reviewed_by, reviewed_at_ms) VALUES ($1, $2, $3, $4, $5, 'open', $6, NULL, NULL) ON CONFLICT (target_kind, target_id, reporter_account) DO NOTHING",
                )
                .bind(&report_id)
                .bind(target_kind.as_str())
                .bind(&target_id)
                .bind(&reporter_key)
                .bind(&reason)
                .bind(now_ms)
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
                        "UPDATE community_posts SET auto_folded = 1 WHERE id = $1 AND report_count >= $2 AND report_reviewed_at_ms IS NULL",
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

async fn purge_expired_chat_in(connection: &mut SqliteConnection, cutoff_ms: i64) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM community_chat_messages WHERE created_at_ms <= $1")
        .bind(cutoff_ms)
        .execute(&mut *connection)
        .await?;
    sqlx::query("DELETE FROM community_live_events WHERE created_at_ms <= $1")
        .bind(cutoff_ms)
        .execute(&mut *connection)
        .await?;
    Ok(())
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
    let has_expired: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM community_chat_messages WHERE created_at_ms <= $1) OR EXISTS(SELECT 1 FROM community_live_events WHERE created_at_ms <= $1)",
    )
    .bind(cutoff_ms)
    .fetch_one(&store.readers)
    .await?;
    if has_expired {
        store
            .synced(move |connection| {
                Box::pin(async move {
                    purge_expired_chat_in(connection, cutoff_ms).await?;
                    Ok(Verdict::Commit(()))
                })
            })
            .await?;
    }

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
                    "INSERT INTO community_chat_messages (account_id, author_name_snapshot, author_is_operator, body, hidden, deleted_at_ms, created_at_ms) VALUES ($1, $2, $3, $4, 0, NULL, $5) RETURNING id",
                )
                .bind(&author_key)
                .bind(&author_name)
                .bind(i64::from(author_is_operator))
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
                    for id in ids {
                        sqlx::query("UPDATE community_inbox_items SET read_at_ms = $3 WHERE account_id = $1 AND id = $2 AND read_at_ms IS NULL")
                            .bind(&account_key)
                            .bind(&id)
                            .bind(now_ms)
                            .execute(&mut *connection)
                            .await?;
                    }
                    for broadcast_id in broadcast_ids {
                        sqlx::query(
                            "INSERT INTO community_broadcast_reads (broadcast_id, account_id, read_at_ms) SELECT id, $2, $3 FROM community_broadcasts WHERE id = $1 ON CONFLICT DO NOTHING",
                        )
                        .bind(&broadcast_id)
                        .bind(&account_key)
                        .bind(now_ms)
                        .execute(&mut *connection)
                        .await?;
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

pub(crate) async fn live_events_after(store: &Store, account: AccountId, after_id: i64, limit: i64) -> Result<Vec<LiveRecord>, sqlx::Error> {
    let account_key = account.to_base64url();
    let rows = sqlx::query(
        "SELECT id, kind, target_account, symbol, payload FROM community_live_events WHERE id > $1 AND (target_account IS NULL OR target_account = $2) ORDER BY id ASC LIMIT $3",
    )
    .bind(after_id)
    .bind(&account_key)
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
                    let post_id = new_id("ntc");
                    sqlx::query(
                        "INSERT INTO community_posts (id, kind, category, title, body, author_account, author_name_snapshot, author_is_operator, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, report_reviewed_at_ms, vote_count, comment_count, report_count, created_at_ms, updated_at_ms) VALUES ($1, 'notice', 'notice', $2, $3, $4, $5, 1, 1, 0, 0, NULL, 0, NULL, 0, 0, 0, $6, $6)",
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
        "SELECT r.id, r.target_kind, r.target_id, r.reporter_account, r.reason, r.status, r.created_at_ms, r.reviewed_by, r.reviewed_at_ms, p.title AS post_title, p.body AS post_body, p.author_account AS post_author, p.author_name_snapshot AS post_author_name, p.hidden AS post_hidden, p.auto_folded AS post_folded, p.report_count AS post_report_count, c.body AS comment_body, c.author_account AS comment_author, c.author_name_snapshot AS comment_author_name, c.hidden AS comment_hidden FROM community_reports r LEFT JOIN community_posts p ON r.target_kind = 'post' AND p.id = r.target_id LEFT JOIN community_comments c ON r.target_kind = 'comment' AND c.id = r.target_id ORDER BY CASE WHEN r.status = 'open' THEN 0 ELSE 1 END, r.created_at_ms DESC LIMIT 200",
    )
    .fetch_all(&store.readers)
    .await?;

    let mut reports = Vec::with_capacity(rows.len());
    for row in rows {
        let kind_text: String = row.try_get("target_kind")?;
        let target_kind = ReportTargetKind::parse(&kind_text).ok_or_else(|| sqlx::Error::Decode(format!("unknown target kind {kind_text}").into()))?;
        let target_id: String = row.try_get("target_id")?;
        let (preview, author_account, author_name, hidden, folded, report_count) = match target_kind {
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
                    row.try_get("post_author")?,
                    row.try_get("post_author_name")?,
                    row.try_get::<Option<i64>, _>("post_hidden")?.unwrap_or(0) != 0,
                    row.try_get::<Option<i64>, _>("post_folded")?.unwrap_or(0) != 0,
                    row.try_get::<Option<i64>, _>("post_report_count")?.unwrap_or(0),
                )
            }
            ReportTargetKind::Comment => {
                let body: Option<String> = row.try_get("comment_body")?;
                (
                    body.map(|text| text.chars().take(120).collect()),
                    row.try_get("comment_author")?,
                    row.try_get("comment_author_name")?,
                    row.try_get::<Option<i64>, _>("comment_hidden")?.unwrap_or(0) != 0,
                    false,
                    1,
                )
            }
            ReportTargetKind::Chat => {
                let chat_row = if let Ok(chat_id) = target_id.parse::<i64>() {
                    sqlx::query("SELECT body, account_id, author_name_snapshot, hidden FROM community_chat_messages WHERE id = $1")
                        .bind(chat_id)
                        .fetch_optional(&store.readers)
                        .await?
                } else {
                    None
                };
                match chat_row {
                    Some(chat) => (
                        Some(chat.try_get::<String, _>("body")?.chars().take(120).collect()),
                        chat.try_get("account_id")?,
                        Some(chat.try_get("author_name_snapshot")?),
                        chat.try_get::<i64, _>("hidden")? != 0,
                        false,
                        1,
                    ),
                    None => (None, None, None, false, false, 1),
                }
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
            target_author_account: author_account,
            target_author_name: author_name,
            target_hidden: hidden,
            target_folded: folded,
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

pub(crate) async fn hide_post(
    store: &Store,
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
    let operator_key = operator.to_base64url();
    store
        .synced(move |connection| {
            Box::pin(async move {
                let updated = sqlx::query("UPDATE community_posts SET auto_folded = $2, report_reviewed_at_ms = $3, updated_at_ms = $3 WHERE id = $1")
                    .bind(&post_id)
                    .bind(i64::from(keep_folded))
                    .bind(now_ms)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                if updated == 0 {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                }
                sqlx::query(
                    "UPDATE community_reports SET status = 'reviewed', reviewed_by = $2, reviewed_at_ms = $3 WHERE target_kind = 'post' AND target_id = $1 AND status = 'open'",
                )
                .bind(&post_id)
                .bind(&operator_key)
                .bind(now_ms)
                .execute(&mut *connection)
                .await?;
                Ok(Verdict::Commit(Ok(keep_folded)))
            })
        })
        .await?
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
