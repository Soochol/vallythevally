use super::super::level::{
    ATTENDANCE_POINTS, COMMENT_POINTS, DAILY_WRITING_CAP, LevelProgress, POST_POINTS, SYMBOL_NOTE_POINTS, level_for_score,
};
use super::super::model::{ChatAuthorSanctionView, CommunityProfileResponse, MyLevelResponse};
use super::{parse_sanction_view_row, resolve_fallback_display_names};
use crate::store::Store;
use contract::ticket::AccountId;
use domain::KstTime;
use sqlx::{Executor, QueryBuilder, Row, Sqlite, SqliteConnection};
use std::collections::{HashMap, HashSet};

const DEFAULT_USER_DISPLAY_NAME: &str = "사용자";
const DEFAULT_OPERATOR_DISPLAY_NAME: &str = "리트레이딩 운영";
const BATCH_CHUNK_SIZE: usize = 250;

macro_rules! kst_day_sql_expr {
    () => {
        "CASE WHEN created_at_ms + 32400000 >= 0 THEN (created_at_ms + 32400000) / 86400000 ELSE (created_at_ms + 32400000 - 86399999) / 86400000 END"
    };
}

macro_rules! single_writing_daily_subquery {
    () => {
        concat!(
            "(SELECT kst_day, SUM(pts) AS daily_points FROM (",
            "SELECT ",
            kst_day_sql_expr!(),
            " AS kst_day, CASE kind WHEN 'analysis' THEN $4 WHEN 'symbol_note' THEN $5 ELSE 0 END AS pts ",
            "FROM community_posts WHERE author_account = $1 AND hidden = 0 AND kind IN ('analysis', 'symbol_note') ",
            "UNION ALL SELECT ",
            kst_day_sql_expr!(),
            " AS kst_day, $6 AS pts FROM community_comments WHERE author_account = $1 AND hidden = 0",
            ") GROUP BY kst_day)"
        )
    };
}

const KST_DAY_SQL_EXPR: &str = kst_day_sql_expr!();
const SINGLE_WRITING_SCORES_SQL: &str = concat!(
    "SELECT COALESCE(SUM(MIN(daily_points, $2)), 0) AS total_writing_score, ",
    "COALESCE(SUM(CASE WHEN kst_day = $3 THEN MIN(daily_points, $2) ELSE 0 END), 0) AS today_writing_points FROM ",
    single_writing_daily_subquery!(),
);
const SINGLE_LEVEL_SUMMARY_SQL: &str = concat!(
    "SELECT (SELECT COUNT(*) FROM account_attendance_days WHERE account_id = $3) AS attendance_days, ",
    "COALESCE(SUM(MIN(daily_points, $2)), 0) AS total_writing_score FROM ",
    single_writing_daily_subquery!(),
);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AuthorLevelSummary {
    pub(crate) level: u8,
    pub(crate) attendance_days: u64,
}

pub(crate) fn author_summary_of(
    levels: &HashMap<String, AuthorLevelSummary>,
    author_account: Option<&str>,
) -> Option<AuthorLevelSummary> {
    author_account.and_then(|key| levels.get(key).copied())
}

pub(crate) fn author_level_of(
    levels: &HashMap<String, AuthorLevelSummary>,
    author_account: Option<&str>,
) -> Option<u8> {
    author_summary_of(levels, author_account).map(|summary| summary.level)
}

struct AccountActivityCounts {
    post_count: u64,
    comment_count: u64,
    editor_pick_count: u64,
}

fn kst_day_from_ms(ms: i64) -> i64 {
    KstTime::from_unix(ms.div_euclid(1_000)).kst_date().days_since_epoch()
}

fn total_score_for(attendance_days: u64, writing_score: u64) -> u64 {
    attendance_days.saturating_mul(ATTENDANCE_POINTS).saturating_add(writing_score)
}

async fn load_single_writing_scores<'e, E: Executor<'e, Database = Sqlite>>(
    executor: E,
    account_key: &str,
    today_day: i64,
) -> Result<(u64, u64), sqlx::Error> {
    let (total_writing, today_writing): (i64, i64) = sqlx::query_as(SINGLE_WRITING_SCORES_SQL)
        .bind(account_key)
        .bind(i64::try_from(DAILY_WRITING_CAP).unwrap_or(3))
        .bind(today_day)
        .bind(i64::try_from(POST_POINTS).unwrap_or(2))
        .bind(i64::try_from(SYMBOL_NOTE_POINTS).unwrap_or(1))
        .bind(i64::try_from(COMMENT_POINTS).unwrap_or(1))
        .fetch_one(executor)
        .await?;
    Ok((u64::try_from(total_writing).unwrap_or(0), u64::try_from(today_writing).unwrap_or(0)))
}

async fn load_account_activity_counts(store: &Store, account_key: &str) -> Result<AccountActivityCounts, sqlx::Error> {
    let (post_count, editor_pick_count): (i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(CASE WHEN kind IN ('analysis', 'symbol_note') THEN 1 ELSE 0 END), 0), COALESCE(SUM(CASE WHEN editor_pick = 1 THEN 1 ELSE 0 END), 0) FROM community_posts WHERE author_account = $1 AND hidden = 0",
    )
    .bind(account_key)
    .fetch_one(&store.readers)
    .await?;
    let comment_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_comments WHERE author_account = $1 AND hidden = 0")
        .bind(account_key)
        .fetch_one(&store.readers)
        .await?;
    Ok(AccountActivityCounts {
        post_count: u64::try_from(post_count).unwrap_or(0),
        comment_count: u64::try_from(comment_count).unwrap_or(0),
        editor_pick_count: u64::try_from(editor_pick_count).unwrap_or(0),
    })
}

async fn load_author_level_summary_with<'e, E: Executor<'e, Database = Sqlite>>(
    executor: E,
    account: AccountId,
) -> Result<AuthorLevelSummary, sqlx::Error> {
    let account_key = account.to_base64url();
    let (attendance_raw, writing_raw): (i64, i64) = sqlx::query_as(SINGLE_LEVEL_SUMMARY_SQL)
        .bind(&account_key)
        .bind(i64::try_from(DAILY_WRITING_CAP).unwrap_or(3))
        .bind(account.as_bytes().as_slice())
        .bind(i64::try_from(POST_POINTS).unwrap_or(2))
        .bind(i64::try_from(SYMBOL_NOTE_POINTS).unwrap_or(1))
        .bind(i64::try_from(COMMENT_POINTS).unwrap_or(1))
        .fetch_one(executor)
        .await?;
    let attendance_days = u64::try_from(attendance_raw).unwrap_or(0);
    let writing_score = u64::try_from(writing_raw).unwrap_or(0);
    let total_score = total_score_for(attendance_days, writing_score);
    Ok(AuthorLevelSummary {
        level: level_for_score(total_score),
        attendance_days,
    })
}

pub(crate) async fn load_author_level_summary_in(
    connection: &mut SqliteConnection,
    account: AccountId,
) -> Result<AuthorLevelSummary, sqlx::Error> {
    load_author_level_summary_with(&mut *connection, account).await
}

pub(crate) async fn load_author_levels_batch(
    store: &Store,
    account_keys: &[String],
    operators: &HashSet<AccountId>,
) -> Result<HashMap<String, AuthorLevelSummary>, sqlx::Error> {
    let mut seen = HashSet::new();
    let mut filtered: Vec<(String, AccountId)> = Vec::new();
    for key in account_keys {
        if !seen.insert(key.as_str()) {
            continue;
        }
        let Ok(account) = AccountId::from_base64url(key) else {
            continue;
        };
        if operators.contains(&account) {
            continue;
        }
        filtered.push((key.clone(), account));
    }
    if filtered.is_empty() {
        return Ok(HashMap::new());
    }

    let mut key_by_bytes: HashMap<[u8; 16], String> = HashMap::with_capacity(filtered.len());
    for (key, account) in &filtered {
        key_by_bytes.insert(*account.as_bytes(), key.clone());
    }

    let mut attendance_by_key: HashMap<String, u64> = HashMap::with_capacity(filtered.len());
    let mut writing_by_key: HashMap<String, u64> = HashMap::with_capacity(filtered.len());

    let daily_cap = i64::try_from(DAILY_WRITING_CAP).unwrap_or(3);
    let post_pts = i64::try_from(POST_POINTS).unwrap_or(2);
    let note_pts = i64::try_from(SYMBOL_NOTE_POINTS).unwrap_or(1);
    let comment_pts = i64::try_from(COMMENT_POINTS).unwrap_or(1);

    for chunk in filtered.chunks(BATCH_CHUNK_SIZE) {
        let mut att_qb = QueryBuilder::<Sqlite>::new("SELECT account_id, COUNT(*) AS cnt FROM account_attendance_days WHERE account_id IN (");
        let mut sep = att_qb.separated(", ");
        for (_, account) in chunk {
            sep.push_bind(account.as_bytes().as_slice());
        }
        att_qb.push(") GROUP BY account_id");
        for row in att_qb.build().fetch_all(&store.readers).await? {
            let raw_id: Vec<u8> = row.try_get("account_id")?;
            let count: i64 = row.try_get("cnt")?;
            if let Ok(bytes) = <[u8; 16]>::try_from(raw_id.as_slice())
                && let Some(key) = key_by_bytes.get(&bytes)
            {
                attendance_by_key.insert(key.clone(), u64::try_from(count).unwrap_or(0));
            }
        }

        let mut write_qb = QueryBuilder::<Sqlite>::new("SELECT author_account, SUM(MIN(daily_points, ");
        write_qb.push_bind(daily_cap);
        write_qb.push(")) AS writing_score FROM (SELECT author_account, kst_day, SUM(pts) AS daily_points FROM (SELECT author_account, ");
        write_qb.push(KST_DAY_SQL_EXPR);
        write_qb.push(" AS kst_day, CASE kind WHEN 'analysis' THEN ");
        write_qb.push_bind(post_pts);
        write_qb.push(" WHEN 'symbol_note' THEN ");
        write_qb.push_bind(note_pts);
        write_qb.push(" ELSE 0 END AS pts FROM community_posts WHERE hidden = 0 AND kind IN ('analysis', 'symbol_note') AND author_account IN (");
        let mut sep = write_qb.separated(", ");
        for (key, _) in chunk {
            sep.push_bind(key);
        }
        write_qb.push(") UNION ALL SELECT author_account, ");
        write_qb.push(KST_DAY_SQL_EXPR);
        write_qb.push(" AS kst_day, ");
        write_qb.push_bind(comment_pts);
        write_qb.push(" AS pts FROM community_comments WHERE hidden = 0 AND author_account IN (");
        let mut sep = write_qb.separated(", ");
        for (key, _) in chunk {
            sep.push_bind(key);
        }
        write_qb.push(")) GROUP BY author_account, kst_day) GROUP BY author_account");
        for row in write_qb.build().fetch_all(&store.readers).await? {
            let author_account: String = row.try_get("author_account")?;
            let score: i64 = row.try_get("writing_score")?;
            writing_by_key.insert(author_account, u64::try_from(score).unwrap_or(0));
        }
    }

    let mut out = HashMap::with_capacity(filtered.len());
    for (key, _) in filtered {
        let attendance_days = attendance_by_key.get(&key).copied().unwrap_or(0);
        let writing_score = writing_by_key.get(&key).copied().unwrap_or(0);
        let total_score = total_score_for(attendance_days, writing_score);
        out.insert(
            key,
            AuthorLevelSummary {
                level: level_for_score(total_score),
                attendance_days,
            },
        );
    }
    Ok(out)
}

async fn resolve_profile_display_name(
    store: &Store,
    account_key: &str,
    nickname: Option<String>,
    is_operator: bool,
) -> Result<String, sqlx::Error> {
    if let Some(clean) = nickname.map(|value| value.trim().to_owned()).filter(|value| !value.is_empty()) {
        return Ok(clean);
    }
    let keys = [account_key.to_owned()];
    if let Some(clean) = resolve_fallback_display_names(store, &keys).await?.remove(account_key) {
        return Ok(clean);
    }
    if is_operator {
        Ok(DEFAULT_OPERATOR_DISPLAY_NAME.to_owned())
    } else {
        Ok(DEFAULT_USER_DISPLAY_NAME.to_owned())
    }
}

async fn load_active_sanction_view(
    store: &Store,
    account_key: &str,
    now_ms: i64,
) -> Result<Option<ChatAuthorSanctionView>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT id, duration, expires_at_ms FROM community_sanctions WHERE account_id = $1 AND lifted_at_ms IS NULL AND (expires_at_ms IS NULL OR expires_at_ms > $2) ORDER BY created_at_ms DESC, rowid DESC LIMIT 1",
    )
    .bind(account_key)
    .bind(now_ms)
    .fetch_optional(&store.readers)
    .await?;
    row.as_ref().map(parse_sanction_view_row).transpose()
}

pub(crate) async fn load_community_profile(
    store: &Store,
    viewer: AccountId,
    target: AccountId,
    now_ms: i64,
    operators: &HashSet<AccountId>,
) -> Result<Option<CommunityProfileResponse>, sqlx::Error> {
    let account_row: Option<(Option<String>,)> = sqlx::query_as(
        "SELECT a.nickname FROM accounts a WHERE a.id = $1 AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = a.id)",
    )
    .bind(target.as_bytes().as_slice())
    .fetch_optional(&store.readers)
    .await?;
    let Some((nickname,)) = account_row else {
        return Ok(None);
    };

    let target_key = target.to_base64url();
    let is_operator = operators.contains(&target);
    let display_name = resolve_profile_display_name(store, &target_key, nickname, is_operator).await?;

    if is_operator {
        return Ok(Some(CommunityProfileResponse {
            account_id: target_key,
            display_name,
            is_operator: true,
            level: None,
            attendance_days: None,
            post_count: None,
            comment_count: None,
            editor_pick_count: None,
            active_sanction: None,
        }));
    }

    let summary = load_author_level_summary_with(&store.readers, target).await?;
    let counts = load_account_activity_counts(store, &target_key).await?;
    let active_sanction = if operators.contains(&viewer) {
        load_active_sanction_view(store, &target_key, now_ms).await?
    } else {
        None
    };

    Ok(Some(CommunityProfileResponse {
        account_id: target_key,
        display_name,
        is_operator: false,
        level: Some(summary.level),
        attendance_days: Some(summary.attendance_days),
        post_count: Some(counts.post_count),
        comment_count: Some(counts.comment_count),
        editor_pick_count: Some(counts.editor_pick_count),
        active_sanction,
    }))
}

pub(crate) async fn load_my_level(
    store: &Store,
    account: AccountId,
    now_ms: i64,
    operators: &HashSet<AccountId>,
) -> Result<MyLevelResponse, sqlx::Error> {
    let attendance_max = u8::try_from(ATTENDANCE_POINTS).unwrap_or(1);
    let writing_max = u8::try_from(DAILY_WRITING_CAP).unwrap_or(3);
    if operators.contains(&account) {
        return Ok(MyLevelResponse {
            is_operator: true,
            level: None,
            score: 0,
            current_level_score: 0,
            next_level_score: None,
            points_to_next_level: None,
            today_attendance_points: 0,
            today_attendance_max: attendance_max,
            today_writing_points: 0,
            today_writing_max: writing_max,
            attendance_days: 0,
            post_count: 0,
            comment_count: 0,
            editor_pick_count: 0,
        });
    }

    let account_key = account.to_base64url();
    let today_day = kst_day_from_ms(now_ms);
    let (attendance_raw, attended_today_raw): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(CASE WHEN day = $2 THEN 1 ELSE 0 END), 0) FROM account_attendance_days WHERE account_id = $1",
    )
    .bind(account.as_bytes().as_slice())
    .bind(today_day)
    .fetch_one(&store.readers)
    .await?;
    let attendance_days = u64::try_from(attendance_raw).unwrap_or(0);
    let today_attendance_points = if attended_today_raw > 0 { attendance_max } else { 0 };

    let (writing_score, today_writing_raw) = load_single_writing_scores(&store.readers, &account_key, today_day).await?;
    let today_writing_points = u8::try_from(today_writing_raw.min(DAILY_WRITING_CAP)).unwrap_or(writing_max);

    let total_score = total_score_for(attendance_days, writing_score);
    let progress = LevelProgress::from_score(total_score);
    let counts = load_account_activity_counts(store, &account_key).await?;

    Ok(MyLevelResponse {
        is_operator: false,
        level: Some(progress.level),
        score: progress.score,
        current_level_score: progress.current_level_score,
        next_level_score: progress.next_level_score,
        points_to_next_level: progress.points_to_next_level,
        today_attendance_points,
        today_attendance_max: attendance_max,
        today_writing_points,
        today_writing_max: writing_max,
        attendance_days,
        post_count: counts.post_count,
        comment_count: counts.comment_count,
        editor_pick_count: counts.editor_pick_count,
    })
}
