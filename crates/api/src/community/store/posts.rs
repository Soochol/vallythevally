use super::super::live::LiveRecord;
use super::super::model::{CommentView, FeedSort, InboxItemView, PostCategory, PostImageView, PostKind, PostView};
use super::super::policy::{PINNED_NOTICE_LIMIT, ValidatedPost};
use super::level::{author_level_of, load_author_level_summary_in, load_author_levels_batch};
use super::{CommunityWriteError, POST_SELECT_COLS, PostFilter, active_sanction_in, current_nickname_in, insert_live_event_in, is_muted, is_operator_key, new_id};
use crate::store::{Store, Verdict, encode_error};
use contract::ticket::AccountId;
use sqlx::{QueryBuilder, Row, Sqlite};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

const POPULAR_HALF_LIFE_MS: i64 = 3 * 86_400_000;
const POPULAR_EPOCH_REF_MS: i64 = 1_700_000_000_000;

#[derive(Debug, Clone, Copy)]
struct HotRank {
    has_votes: bool,
    score: f64,
    created_at_ms: i64,
}

fn hot_rank_key(vote_count: i64, created_at_ms: i64) -> HotRank {
    if vote_count <= 0 {
        return HotRank { has_votes: false, score: 0.0, created_at_ms };
    }
    let pow2 = i64::from(vote_count.trailing_zeros());
    let odd = vote_count >> pow2;
    let shifted_ms = created_at_ms.saturating_sub(POPULAR_EPOCH_REF_MS).saturating_add(pow2.saturating_mul(POPULAR_HALF_LIFE_MS));
    let score = (odd as f64).log2() + (shifted_ms as f64) / (POPULAR_HALF_LIFE_MS as f64);
    HotRank { has_votes: true, score, created_at_ms }
}

fn compare_hot_rank_desc(a: HotRank, a_rowid: i64, b: HotRank, b_rowid: i64) -> Ordering {
    b.has_votes
        .cmp(&a.has_votes)
        .then_with(|| b.score.total_cmp(&a.score))
        .then_with(|| b.created_at_ms.cmp(&a.created_at_ms))
        .then_with(|| b_rowid.cmp(&a_rowid))
}

#[derive(Debug, Clone)]
pub(crate) struct StoredImage {
    pub(crate) id: String,
    pub(crate) mime: String,
    pub(crate) bytes: Vec<u8>,
    pub(crate) width: i64,
    pub(crate) height: i64,
}

pub(crate) struct PostListPage {
    pub(crate) notices: Vec<PostView>,
    pub(crate) posts: Vec<PostView>,
    pub(crate) total: i64,
    pub(crate) has_more: bool,
}

pub(crate) struct CreatedPost {
    pub(crate) post: PostView,
    pub(crate) live_events: Vec<LiveRecord>,
}

pub(crate) struct CreatedComment {
    pub(crate) comment: CommentView,
    pub(crate) live_event: Option<LiveRecord>,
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
    viewer_key: Option<&str>,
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
    if let Some(viewer_key) = viewer_key {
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
    }

    let author_keys: Vec<String> = rows.iter().filter_map(|row| row.author_account.clone()).collect();
    let author_levels = load_author_levels_batch(store, &author_keys, operators).await?;

    Ok(rows
        .into_iter()
        .map(|row| {
            let redact = row.auto_folded && !viewer_is_operator;
            let author_is_operator = is_operator_key(operators, row.author_account.as_deref());
            let author_level = author_level_of(&author_levels, row.author_account.as_deref());
            let is_mine = viewer_key.is_some_and(|key| row.author_account.as_deref() == Some(key));
            let author_account = if viewer_key.is_some() { row.author_account } else { None };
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
                author_account,
                author_name: row.author_name_snapshot,
                author_is_operator,
                author_level,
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

fn push_post_filters(qb: &mut QueryBuilder<Sqlite>, filter: &PostFilter, viewer_key: Option<&str>, viewer_is_operator: bool) {
    qb.push(" WHERE 1 = 1");
    if !viewer_is_operator {
        qb.push(" AND p.hidden = 0");
        if let Some(viewer_key) = viewer_key {
            qb.push(" AND (p.author_account IS NULL OR p.kind = 'notice' OR NOT EXISTS (SELECT 1 FROM community_mutes m WHERE m.account_id = ");
            qb.push_bind(viewer_key.to_owned());
            qb.push(" AND m.muted_account_id = p.author_account))");
        }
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
    if let Some(symbol) = filter.symbol.as_deref() {
        qb.push(" AND EXISTS (SELECT 1 FROM community_post_symbols ps WHERE ps.post_id = p.id AND ps.symbol = ");
        qb.push_bind(symbol.to_owned());
        qb.push(")");
    }
    if let Some(query) = filter.query.as_deref() {
        let pattern = format!("%{query}%");
        if viewer_is_operator {
            qb.push(" AND (p.title LIKE ");
            qb.push_bind(pattern.clone());
            qb.push(" OR p.body LIKE ");
            qb.push_bind(pattern);
            qb.push(")");
        } else {
            qb.push(" AND (p.title LIKE ");
            qb.push_bind(pattern.clone());
            qb.push(" OR (p.auto_folded = 0 AND p.body LIKE ");
            qb.push_bind(pattern);
            qb.push("))");
        }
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
) -> Result<StoredImage, CommunityWriteError> {
    let id = new_id("img");
    let owner_key = owner.to_base64url();
    let width_i64 = i64::from(width);
    let height_i64 = i64::from(height);
    let id_clone = id.clone();
    let bytes_clone = bytes.clone();
    store
        .synced(move |connection| {
            Box::pin(async move {
                if let Some(reason) = active_sanction_in(connection, &owner_key, now_ms).await? {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Sanctioned(reason))));
                }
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
                Ok(Verdict::Commit(Ok(())))
            })
        })
        .await??;
    Ok(StoredImage { id, mime: mime.to_owned(), bytes, width: width_i64, height: height_i64 })
}

pub(crate) async fn load_image(store: &Store, id: &str, viewer_is_operator: bool) -> Result<Option<StoredImage>, sqlx::Error> {
    let row = if viewer_is_operator {
        sqlx::query("SELECT id, mime, bytes, width, height FROM community_images WHERE id = $1")
            .bind(id)
            .fetch_optional(&store.readers)
            .await?
    } else {
        sqlx::query(
            "SELECT i.id, i.mime, i.bytes, i.width, i.height FROM community_images i WHERE i.id = $1 AND NOT EXISTS (SELECT 1 FROM community_post_images pi JOIN community_posts p ON p.id = pi.post_id WHERE pi.image_id = i.id AND (p.hidden = 1 OR p.auto_folded = 1))",
        )
        .bind(id)
        .fetch_optional(&store.readers)
        .await?
    };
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
    viewer: Option<AccountId>,
    filter: &PostFilter,
    operators: &HashSet<AccountId>,
) -> Result<PostListPage, sqlx::Error> {
    let viewer_key = viewer.map(|account| account.to_base64url());
    let viewer_is_operator = viewer.is_some_and(|account| operators.contains(&account));

    let mut notice_qb = QueryBuilder::<Sqlite>::new("SELECT ");
    notice_qb.push(POST_SELECT_COLS);
    notice_qb.push(" FROM community_posts p WHERE p.kind = 'notice' AND p.pinned_notice = 1 AND p.hidden = 0 ORDER BY p.created_at_ms DESC, p.rowid DESC LIMIT ");
    notice_qb.push_bind(PINNED_NOTICE_LIMIT);
    let notice_rows = notice_qb
        .build()
        .fetch_all(&store.readers)
        .await?
        .iter()
        .map(post_row_from_sqlite)
        .collect::<Result<Vec<_>, _>>()?;

    let (total, post_rows) = match filter.feed {
        FeedSort::Latest => {
            let mut count_qb = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM community_posts p");
            push_post_filters(&mut count_qb, filter, viewer_key.as_deref(), viewer_is_operator);
            let total: i64 = count_qb.build_query_scalar().fetch_one(&store.readers).await?;

            let mut select_qb = QueryBuilder::<Sqlite>::new("SELECT ");
            select_qb.push(POST_SELECT_COLS);
            select_qb.push(" FROM community_posts p");
            push_post_filters(&mut select_qb, filter, viewer_key.as_deref(), viewer_is_operator);
            select_qb.push(" ORDER BY p.created_at_ms DESC, p.rowid DESC LIMIT ");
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
            (total, post_rows)
        }
        FeedSort::Popular => list_popular_post_rows(store, filter, viewer_key.as_deref(), viewer_is_operator).await?,
    };

    let notices = hydrate_posts(store, notice_rows, viewer_key.as_deref(), viewer_is_operator, operators).await?;
    let posts = hydrate_posts(store, post_rows, viewer_key.as_deref(), viewer_is_operator, operators).await?;
    let has_more = (filter.offset as i64).saturating_add(posts.len() as i64) < total;
    Ok(PostListPage { notices, posts, total, has_more })
}

async fn list_popular_post_rows(
    store: &Store,
    filter: &PostFilter,
    viewer_key: Option<&str>,
    viewer_is_operator: bool,
) -> Result<(i64, Vec<PostRow>), sqlx::Error> {
    let mut candidate_qb = QueryBuilder::<Sqlite>::new("SELECT p.rowid AS row_id, p.vote_count, p.created_at_ms FROM community_posts p");
    push_post_filters(&mut candidate_qb, filter, viewer_key, viewer_is_operator);
    let mut candidates: Vec<(i64, HotRank)> = candidate_qb
        .build()
        .fetch_all(&store.readers)
        .await?
        .into_iter()
        .map(|row| {
            let rowid: i64 = row.try_get("row_id")?;
            let vote_count: i64 = row.try_get("vote_count")?;
            let created_at_ms: i64 = row.try_get("created_at_ms")?;
            Ok((rowid, hot_rank_key(vote_count, created_at_ms)))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;

    let total = candidates.len() as i64;
    candidates.sort_by(|&(a_rowid, a_rank), &(b_rowid, b_rank)| compare_hot_rank_desc(a_rank, a_rowid, b_rank, b_rowid));

    let start = filter.offset.min(candidates.len());
    let end = start.saturating_add(filter.limit).min(candidates.len());
    let page_rowids: Vec<i64> = candidates[start..end].iter().map(|&(rowid, _)| rowid).collect();
    if page_rowids.is_empty() {
        return Ok((total, Vec::new()));
    }

    let mut page_qb = QueryBuilder::<Sqlite>::new("SELECT p.rowid AS row_id, ");
    page_qb.push(POST_SELECT_COLS);
    page_qb.push(" FROM community_posts p WHERE p.rowid IN (");
    let mut sep = page_qb.separated(", ");
    for rowid in &page_rowids {
        sep.push_bind(*rowid);
    }
    page_qb.push(")");

    let mut rows_by_rowid: HashMap<i64, PostRow> = page_qb
        .build()
        .fetch_all(&store.readers)
        .await?
        .into_iter()
        .map(|row| Ok((row.try_get::<i64, _>("row_id")?, post_row_from_sqlite(&row)?)))
        .collect::<Result<HashMap<_, _>, sqlx::Error>>()?;

    let post_rows = page_rowids.into_iter().filter_map(|rowid| rows_by_rowid.remove(&rowid)).collect();
    Ok((total, post_rows))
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
                let author_name = current_nickname_in(connection, author, author_name).await?;
                sqlx::query(
                    "INSERT INTO community_posts (id, kind, category, title, body, author_account, author_name_snapshot, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, report_reviewed_at_ms, vote_count, comment_count, report_count, created_at_ms, updated_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, 0, NULL, 0, NULL, 0, 0, 0, $8, $8)",
                )
                .bind(&post_id)
                .bind(validated.kind.as_str())
                .bind(validated.category.as_str())
                .bind(&validated.title)
                .bind(&validated.body)
                .bind(&author_key)
                .bind(&author_name)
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
                let author_level = if author_is_operator {
                    None
                } else {
                    Some(load_author_level_summary_in(connection, author).await?.level)
                };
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
                    author_level,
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
    let mut post_qb = QueryBuilder::<Sqlite>::new("SELECT ");
    post_qb.push(POST_SELECT_COLS);
    post_qb.push(" FROM community_posts p WHERE p.id = ");
    post_qb.push_bind(post_id);
    let row = post_qb.build().fetch_optional(&store.readers).await?;
    let Some(row) = row else { return Ok(None) };
    let post_row = post_row_from_sqlite(&row)?;
    if post_row.hidden && !viewer_is_operator {
        return Ok(None);
    }
    if !viewer_is_operator
        && post_row.kind != PostKind::Notice
        && let Some(author_account) = post_row.author_account.as_deref()
        && is_muted(&store.readers, &viewer_key, author_account).await?
    {
        return Ok(None);
    }
    let mut posts = hydrate_posts(store, vec![post_row], Some(&viewer_key), viewer_is_operator, operators).await?;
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

    let mut comment_author_keys = Vec::new();
    for row in &comment_rows {
        if let Some(author) = row.try_get::<Option<String>, _>("author_account")? {
            comment_author_keys.push(author);
        }
    }
    let comment_levels = load_author_levels_batch(store, &comment_author_keys, operators).await?;

    let comments = comment_rows
        .into_iter()
        .map(|row| {
            let author_account: Option<String> = row.try_get("author_account")?;
            let author_is_operator = is_operator_key(operators, author_account.as_deref());
            let author_level = author_level_of(&comment_levels, author_account.as_deref());
            let is_mine = author_account.as_deref() == Some(viewer_key.as_str());
            Ok(CommentView {
                id: row.try_get("id")?,
                post_id: row.try_get("post_id")?,
                body: row.try_get("body")?,
                author_account,
                author_name: row.try_get("author_name_snapshot")?,
                author_is_operator,
                author_level,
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
                let image_ids: Vec<String> = sqlx::query_scalar("SELECT image_id FROM community_post_images WHERE post_id = $1")
                    .bind(&post_id)
                    .fetch_all(&mut *connection)
                    .await?;
                sqlx::query("DELETE FROM community_posts WHERE id = $1").bind(&post_id).execute(&mut *connection).await?;
                if !image_ids.is_empty() {
                    let mut qb = QueryBuilder::<Sqlite>::new("DELETE FROM community_images WHERE id IN (");
                    let mut sep = qb.separated(", ");
                    for image_id in &image_ids {
                        sep.push_bind(image_id);
                    }
                    qb.push(") AND NOT EXISTS (SELECT 1 FROM community_post_images pi WHERE pi.image_id = community_images.id)");
                    qb.build().execute(&mut *connection).await?;
                }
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
                let author_name = current_nickname_in(connection, author, author_name).await?;
                sqlx::query(
                    "INSERT INTO community_comments (id, post_id, body, author_account, author_name_snapshot, hidden, hidden_reason, created_at_ms) VALUES ($1, $2, $3, $4, $5, 0, NULL, $6)",
                )
                .bind(&comment_id)
                .bind(&post_id)
                .bind(&body)
                .bind(&author_key)
                .bind(&author_name)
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

                let author_level = if author_is_operator {
                    None
                } else {
                    Some(load_author_level_summary_in(connection, author).await?.level)
                };
                let comment = CommentView {
                    id: comment_id,
                    post_id,
                    body,
                    author_account: Some(author_key),
                    author_name,
                    author_is_operator,
                    author_level,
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
                let row: Option<(String, Option<String>, i64)> =
                    sqlx::query_as("SELECT post_id, author_account, hidden FROM community_comments WHERE id = $1")
                        .bind(&comment_id)
                        .fetch_optional(&mut *connection)
                        .await?;
                let Some((post_id, author_account, hidden)) = row else {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::NotFound)));
                };
                if !is_operator && author_account.as_deref() != Some(actor_key.as_str()) {
                    return Ok(Verdict::Rollback(Err(CommunityWriteError::Forbidden("본인 댓글만 삭제할 수 있습니다"))));
                }
                sqlx::query("DELETE FROM community_comments WHERE id = $1").bind(&comment_id).execute(&mut *connection).await?;
                if hidden == 0 {
                    sqlx::query("UPDATE community_posts SET comment_count = MAX(0, comment_count - 1) WHERE id = $1")
                        .bind(&post_id)
                        .execute(&mut *connection)
                        .await?;
                }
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

#[cfg(test)]
mod tests {
    use super::{POPULAR_EPOCH_REF_MS, compare_hot_rank_desc, hot_rank_key};
    use std::cmp::Ordering;

    const DAY_MS: i64 = 86_400_000;

    #[test]
    fn nineteen_day_old_48_votes_ranks_below_one_day_old_18_votes() {
        let now_ms = POPULAR_EPOCH_REF_MS + 100 * DAY_MS;
        let old_48 = hot_rank_key(48, now_ms - 19 * DAY_MS);
        let fresh_18 = hot_rank_key(18, now_ms - DAY_MS);

        assert!(fresh_18.score > old_48.score);
        assert_eq!(compare_hot_rank_desc(fresh_18, 1, old_48, 2), Ordering::Less);
        assert_eq!(compare_hot_rank_desc(old_48, 2, fresh_18, 1), Ordering::Greater);
    }

    #[test]
    fn exact_half_life_ties_share_score_and_prefer_newer_posts() {
        let t0 = POPULAR_EPOCH_REF_MS + 30 * DAY_MS;
        let ten_at_t0 = hot_rank_key(10, t0);
        let five_at_t0_plus_3d = hot_rank_key(5, t0 + 3 * DAY_MS);
        assert_eq!(ten_at_t0.score.to_bits(), five_at_t0_plus_3d.score.to_bits());
        assert_eq!(compare_hot_rank_desc(five_at_t0_plus_3d, 1, ten_at_t0, 2), Ordering::Less);

        let mut group = [
            ("40@0d", 4i64, hot_rank_key(40, t0)),
            ("20@3d", 3i64, hot_rank_key(20, t0 + 3 * DAY_MS)),
            ("10@6d", 2i64, hot_rank_key(10, t0 + 6 * DAY_MS)),
            ("5@9d", 1i64, hot_rank_key(5, t0 + 9 * DAY_MS)),
        ];
        for (_, _, rank) in &group {
            assert_eq!(rank.score.to_bits(), group[0].2.score.to_bits());
        }
        group.sort_by(|a, b| compare_hot_rank_desc(a.2, a.1, b.2, b.1));
        let ordered: Vec<&str> = group.into_iter().map(|(label, _, _)| label).collect();
        assert_eq!(ordered, vec!["5@9d", "10@6d", "20@3d", "40@0d"]);
    }

    #[test]
    fn positive_votes_always_beat_zero_votes_and_zero_votes_order_newest_first() {
        let now_ms = POPULAR_EPOCH_REF_MS + 500 * DAY_MS;
        let ancient_voted = hot_rank_key(1, now_ms - 365 * 50 * DAY_MS);
        let brand_new_unvoted = hot_rank_key(0, now_ms);
        let older_unvoted = hot_rank_key(0, now_ms - DAY_MS);

        assert_eq!(compare_hot_rank_desc(ancient_voted, 1, brand_new_unvoted, 10), Ordering::Less);
        assert_eq!(compare_hot_rank_desc(brand_new_unvoted, 1, older_unvoted, 10), Ordering::Less);
        assert_eq!(compare_hot_rank_desc(brand_new_unvoted, 20, brand_new_unvoted, 10), Ordering::Less);
    }
}
