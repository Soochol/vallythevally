use std::collections::HashSet;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::get;
use domain::StockCode;
use pattern::{MAX_WINDOW_BARS, MIN_WINDOW_BARS, PatternRef};
use serde::{Deserialize, Serialize};
use setup::{DocumentKind, MAX_SIMILAR_PATTERNS, SIMILAR_PATTERN_LIMIT};
use sqlx::Row;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteRow;
use ts_rs::TS;

use crate::api::{ApiErrorCode, KstDate, Market, Revision, SimilarWindowFilters, UnixSeconds};
use crate::db::AppDb;
use crate::http::{ApiFailure, AppState};
use crate::pattern_run::{PatternBar, PatternBarFeature, PatternComponentScores, PatternTrendFrame};
use crate::setup_documents::Refusal;
use crate::sync_log;
use crate::user_routes::read_json;
use crate::userdata::{StoreError, check_newer, corrupt};

pub const MAX_SIMILAR_PATTERN_NAME_CHARS: usize = 40;
pub const MAX_SIMILAR_PATTERN_MEMO_CHARS: usize = 300;
pub const MAX_SIMILAR_PATTERN_TAGS: usize = 8;
pub const MAX_SIMILAR_PATTERN_TAG_CHARS: usize = 16;
pub const MAX_SIMILAR_PATTERN_BOOKMARKS: usize = 30;
pub const MAX_SIMILAR_PATTERN_SNAPSHOT: usize = 30;
pub const MAX_SIMILAR_PATTERN_PREVIEW_BARS: usize = 25;
pub const MAX_SIMILAR_PATTERN_LABEL_CHARS: usize = 80;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SavedPatternRef {
    pub code: Option<String>,
    pub name: Option<String>,
    pub start: Option<KstDate>,
    pub end: Option<KstDate>,
    pub market: Option<Market>,
    pub bar_count: u32,
    pub features: Vec<PatternBarFeature>,
    pub frame: PatternTrendFrame,
    pub bars: Vec<PatternBar>,
    pub core_start_index: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SavedPatternBookmark {
    pub code: String,
    pub end: KstDate,
    pub score: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SavedMiniBar {
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SavedPatternSnapshotItem {
    pub code: String,
    pub name: String,
    pub start: KstDate,
    pub end: KstDate,
    pub score: f32,
    pub components: PatternComponentScores,
    pub dtw_shift: u8,
    pub dir_mismatches: u8,
    pub frame: PatternTrendFrame,
    pub core_start_index: u32,
    pub last_bar_label: Option<String>,
    pub mini_bars: Vec<SavedMiniBar>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SimilarPatternInput {
    pub id: String,
    pub name: String,
    pub memo: String,
    pub tags: Vec<String>,
    #[serde(rename = "ref")]
    pub reference: SavedPatternRef,
    pub filters: SimilarWindowFilters,
    pub bookmarks: Vec<SavedPatternBookmark>,
    pub snapshot: Vec<SavedPatternSnapshotItem>,
    pub saved_last_day: Option<KstDate>,
    pub revision: Revision,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SimilarPattern {
    pub id: String,
    pub name: String,
    pub memo: String,
    pub tags: Vec<String>,
    #[serde(rename = "ref")]
    pub reference: SavedPatternRef,
    pub filters: SimilarWindowFilters,
    pub bookmarks: Vec<SavedPatternBookmark>,
    pub snapshot: Vec<SavedPatternSnapshotItem>,
    pub saved_last_day: Option<KstDate>,
    pub revision: Revision,
    pub updated_at: UnixSeconds,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SimilarPatternSummary {
    pub id: String,
    pub name: String,
    pub memo: String,
    pub tags: Vec<String>,
    pub code: Option<String>,
    pub stock_name: Option<String>,
    pub start: Option<KstDate>,
    pub end: Option<KstDate>,
    pub bar_count: u32,
    pub frame: PatternTrendFrame,
    pub bars: Vec<PatternBar>,
    pub core_start_index: u32,
    pub filters: SimilarWindowFilters,
    pub bookmark_count: u32,
    pub snapshot_count: u32,
    pub saved_last_day: Option<KstDate>,
    pub revision: Revision,
    pub updated_at: UnixSeconds,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredBody {
    memo: String,
    tags: Vec<String>,
    #[serde(rename = "ref")]
    reference: SavedPatternRef,
    filters: SimilarWindowFilters,
    bookmarks: Vec<SavedPatternBookmark>,
    snapshot: Vec<SavedPatternSnapshotItem>,
    saved_last_day: Option<KstDate>,
}

impl SimilarPatternInput {
    pub fn saved_at(self, updated_at: UnixSeconds) -> SimilarPattern {
        let SimilarPatternInput { id, name, memo, tags, reference, filters, bookmarks, snapshot, saved_last_day, revision } = self;
        SimilarPattern { id, name, memo, tags, reference, filters, bookmarks, snapshot, saved_last_day, revision, updated_at }
    }
}

impl SimilarPattern {
    pub fn input(&self) -> SimilarPatternInput {
        SimilarPatternInput {
            id: self.id.clone(),
            name: self.name.clone(),
            memo: self.memo.clone(),
            tags: self.tags.clone(),
            reference: self.reference.clone(),
            filters: self.filters,
            bookmarks: self.bookmarks.clone(),
            snapshot: self.snapshot.clone(),
            saved_last_day: self.saved_last_day,
            revision: self.revision,
        }
    }

    pub fn summary(&self) -> SimilarPatternSummary {
        SimilarPatternSummary {
            id: self.id.clone(),
            name: self.name.clone(),
            memo: self.memo.clone(),
            tags: self.tags.clone(),
            code: self.reference.code.clone(),
            stock_name: self.reference.name.clone(),
            start: self.reference.start,
            end: self.reference.end,
            bar_count: self.reference.bar_count,
            frame: self.reference.frame,
            bars: self.reference.bars.clone(),
            core_start_index: self.reference.core_start_index,
            filters: self.filters,
            bookmark_count: self.bookmarks.len() as u32,
            snapshot_count: self.snapshot.len() as u32,
            saved_last_day: self.saved_last_day,
            revision: self.revision,
            updated_at: self.updated_at,
        }
    }
}

#[derive(Debug)]
pub enum SimilarPatternError {
    LimitReached,
    Store(StoreError),
}

impl From<StoreError> for SimilarPatternError {
    fn from(e: StoreError) -> Self {
        SimilarPatternError::Store(e)
    }
}

impl From<sqlx::Error> for SimilarPatternError {
    fn from(e: sqlx::Error) -> Self {
        SimilarPatternError::Store(StoreError::from(e))
    }
}

impl From<SimilarPatternError> for ApiFailure {
    fn from(e: SimilarPatternError) -> Self {
        match e {
            SimilarPatternError::LimitReached => ApiFailure::new(ApiErrorCode::PayloadTooLarge, limit_reached_message()),
            SimilarPatternError::Store(store) => ApiFailure::from(store),
        }
    }
}

pub(crate) fn limit_reached_message() -> String {
    format!("유사 패턴은 최대 {MAX_SIMILAR_PATTERNS}개까지 저장할 수 있습니다")
}

fn invalid(why: impl Into<String>) -> Refusal {
    Refusal::Invalid(why.into())
}

fn check_score(score: f32, what: &str) -> Result<(), Refusal> {
    if !score.is_finite() || !(0.0..=100.0).contains(&score) {
        return Err(invalid(format!("{what} 점수는 0~100 사이의 유한한 수여야 합니다")));
    }
    Ok(())
}

fn check_pattern_bar(bar: &PatternBar) -> Result<(), Refusal> {
    let finite = bar.open.is_finite()
        && bar.high.is_finite()
        && bar.low.is_finite()
        && bar.close.is_finite()
        && bar.ma5.is_none_or(f64::is_finite)
        && bar.ma20.is_none_or(f64::is_finite)
        && bar.ma60.is_none_or(f64::is_finite)
        && bar.atr20.is_none_or(f64::is_finite)
        && bar.vma20.is_none_or(f64::is_finite);
    if !finite {
        return Err(invalid("미리보기 봉 가격은 유한한 수여야 합니다"));
    }
    Ok(())
}

fn check_reference(reference: &SavedPatternRef) -> Result<(), Refusal> {
    let bar_count = reference.bar_count as usize;
    if !(MIN_WINDOW_BARS..=MAX_WINDOW_BARS).contains(&bar_count) {
        return Err(invalid(format!("기준 봉 수는 {MIN_WINDOW_BARS}~{MAX_WINDOW_BARS}봉이어야 합니다: {}", reference.bar_count)));
    }
    if reference.features.len() != bar_count {
        return Err(invalid(format!("특징 열 길이({})가 기준 봉 수({})와 다릅니다", reference.features.len(), reference.bar_count)));
    }
    PatternRef::from_features(reference.features.clone(), reference.frame, None)
        .map_err(|e| invalid(e.to_string()))?;
    if let Some(code) = &reference.code
        && StockCode::parse(code).is_err()
    {
        return Err(invalid(format!("기준 종목코드 형식이 아닙니다: {code}")));
    }
    if let Some(name) = &reference.name
        && (name.contains('\0') || name.chars().count() > MAX_SIMILAR_PATTERN_LABEL_CHARS)
    {
        return Err(invalid(format!("종목 이름은 NUL 문자 없이 {MAX_SIMILAR_PATTERN_LABEL_CHARS}자 이하여야 합니다")));
    }
    if let (Some(start), Some(end)) = (reference.start, reference.end)
        && start.0 > end.0
    {
        return Err(invalid(format!("기준 시작일({})이 종료일({})보다 늦습니다", start.0, end.0)));
    }
    if reference.bars.len() > MAX_SIMILAR_PATTERN_PREVIEW_BARS {
        return Err(invalid(format!("미리보기 봉은 최대 {MAX_SIMILAR_PATTERN_PREVIEW_BARS}개까지 보관할 수 있습니다")));
    }
    if reference.bars.is_empty() {
        if reference.core_start_index != 0 {
            return Err(invalid("미리보기 봉이 비어 있으면 coreStartIndex는 0이어야 합니다"));
        }
    } else if (reference.core_start_index as usize).saturating_add(bar_count) > reference.bars.len() {
        return Err(invalid("미리보기 봉 범위가 기준 구간을 담지 못합니다"));
    }
    for bar in &reference.bars {
        check_pattern_bar(bar)?;
    }
    Ok(())
}

fn check_bookmarks(bookmarks: &[SavedPatternBookmark]) -> Result<(), Refusal> {
    if bookmarks.len() > MAX_SIMILAR_PATTERN_BOOKMARKS {
        return Err(invalid(format!("북마크는 최대 {MAX_SIMILAR_PATTERN_BOOKMARKS}건까지 저장할 수 있습니다")));
    }
    let mut seen = HashSet::with_capacity(bookmarks.len());
    for item in bookmarks {
        if StockCode::parse(&item.code).is_err() {
            return Err(invalid(format!("북마크 종목코드 형식이 아닙니다: {}", item.code)));
        }
        check_score(item.score, "북마크")?;
        if !seen.insert((item.code.as_str(), item.end.0)) {
            return Err(invalid(format!("같은 북마크가 중복되었습니다: {} {}", item.code, item.end.0)));
        }
    }
    Ok(())
}

fn check_snapshot(snapshot: &[SavedPatternSnapshotItem]) -> Result<(), Refusal> {
    if snapshot.len() > MAX_SIMILAR_PATTERN_SNAPSHOT {
        return Err(invalid(format!("저장 당시 결과는 최대 {MAX_SIMILAR_PATTERN_SNAPSHOT}건까지 보관할 수 있습니다")));
    }
    for item in snapshot {
        if StockCode::parse(&item.code).is_err() {
            return Err(invalid(format!("사례 종목코드 형식이 아닙니다: {}", item.code)));
        }
        if item.name.contains('\0') || item.name.chars().count() > MAX_SIMILAR_PATTERN_LABEL_CHARS {
            return Err(invalid(format!("사례 종목 이름은 NUL 문자 없이 {MAX_SIMILAR_PATTERN_LABEL_CHARS}자 이하여야 합니다")));
        }
        if item.start.0 > item.end.0 {
            return Err(invalid(format!("사례 시작일({})이 종료일({})보다 늦습니다", item.start.0, item.end.0)));
        }
        check_score(item.score, "사례 일치도")?;
        let PatternComponentScores { body, tail, gap, ma_position, volume } = item.components;
        check_score(body, "몸통")?;
        check_score(tail, "꼬리")?;
        check_score(gap, "갭")?;
        if let Some(v) = ma_position {
            check_score(v, "이평 위치")?;
        }
        if let Some(v) = volume {
            check_score(v, "거래량")?;
        }
        if let Some(label) = &item.last_bar_label
            && (label.contains('\0') || label.chars().count() > MAX_SIMILAR_PATTERN_LABEL_CHARS)
        {
            return Err(invalid(format!("마지막 봉 설명은 NUL 문자 없이 {MAX_SIMILAR_PATTERN_LABEL_CHARS}자 이하여야 합니다")));
        }
        if item.mini_bars.len() > MAX_SIMILAR_PATTERN_PREVIEW_BARS {
            return Err(invalid(format!("사례 미니 봉은 최대 {MAX_SIMILAR_PATTERN_PREVIEW_BARS}개까지 보관할 수 있습니다")));
        }
        if !item.mini_bars.is_empty() && item.core_start_index as usize >= item.mini_bars.len() {
            return Err(invalid("사례 coreStartIndex가 미니 봉 범위를 넘습니다"));
        }
        if item.mini_bars.is_empty() && item.core_start_index != 0 {
            return Err(invalid("사례 미니 봉이 비어 있으면 coreStartIndex는 0이어야 합니다"));
        }
        for bar in &item.mini_bars {
            if !(bar.o.is_finite() && bar.h.is_finite() && bar.l.is_finite() && bar.c.is_finite()) {
                return Err(invalid("사례 미니 봉 값은 유한한 수여야 합니다"));
            }
        }
    }
    Ok(())
}

pub(crate) fn serialize_without_revision(value: &impl Serialize) -> Result<serde_json::Value, serde_json::Error> {
    let raw = serde_json::to_string(value)?;
    let mut parsed: serde_json::Value = serde_json::from_str(&raw)?;
    if let serde_json::Value::Object(fields) = &mut parsed {
        fields.remove("revision");
    }
    Ok(parsed)
}

const MAX_SIMILAR_PATTERN_REVISION: i64 = (1_i64 << 53) - 1;

pub(crate) fn check_similar_pattern(path_id: &str, input: &SimilarPatternInput) -> Result<(), Refusal> {
    if !DocumentKind::SimilarPattern.accepts_id(path_id) {
        return Err(invalid(format!("패턴 id는 영문자·숫자·`-`·`_`로 1~64바이트여야 합니다: {path_id}")));
    }
    if input.id != path_id {
        return Err(invalid(format!("주소의 id({path_id})와 본문의 id({})가 다릅니다", input.id)));
    }
    if input.revision.0 < 0 || input.revision.0 > MAX_SIMILAR_PATTERN_REVISION {
        return Err(invalid(format!("revision은 0..={MAX_SIMILAR_PATTERN_REVISION} 범위여야 합니다: {}", input.revision.0)));
    }
    let name = input.name.trim();
    if name.is_empty() || name != input.name || name.contains('\0') || name.chars().count() > MAX_SIMILAR_PATTERN_NAME_CHARS {
        return Err(invalid(format!("패턴 이름은 앞뒤 공백·NUL 문자 없이 1~{MAX_SIMILAR_PATTERN_NAME_CHARS}자여야 합니다: {:?}", input.name)));
    }
    if input.memo.contains('\0') || input.memo.chars().count() > MAX_SIMILAR_PATTERN_MEMO_CHARS {
        return Err(invalid(format!("메모는 NUL 문자 없이 {MAX_SIMILAR_PATTERN_MEMO_CHARS}자 이하여야 합니다")));
    }
    if input.tags.len() > MAX_SIMILAR_PATTERN_TAGS {
        return Err(invalid(format!("태그는 최대 {MAX_SIMILAR_PATTERN_TAGS}개까지 넣을 수 있습니다")));
    }
    let mut seen_tags = HashSet::with_capacity(input.tags.len());
    for raw in &input.tags {
        let tag = raw.trim();
        if tag.is_empty() || tag != raw || tag.contains('\0') || tag.chars().count() > MAX_SIMILAR_PATTERN_TAG_CHARS {
            return Err(invalid(format!("태그는 앞뒤 공백·NUL 문자 없이 1~{MAX_SIMILAR_PATTERN_TAG_CHARS}자여야 합니다: {raw:?}")));
        }
        if !seen_tags.insert(tag) {
            return Err(invalid(format!("같은 태그가 중복되었습니다: {tag:?}")));
        }
    }
    check_reference(&input.reference)?;
    check_bookmarks(&input.bookmarks)?;
    check_snapshot(&input.snapshot)?;
    let value = serialize_without_revision(input).map_err(|e| invalid(format!("유사 패턴 본문을 직렬화할 수 없습니다: {e}")))?;
    if value.to_string().len() > SIMILAR_PATTERN_LIMIT {
        return Err(Refusal::TooLarge { what: "유사 패턴 본문", limit: SIMILAR_PATTERN_LIMIT });
    }
    Ok(())
}

fn read_similar_pattern(row: &SqliteRow) -> Result<SimilarPattern, StoreError> {
    let raw_body: String = row.get("body");
    let body: StoredBody = serde_json::from_str(&raw_body).map_err(|e| corrupt("similar_patterns.body", e))?;
    Ok(SimilarPattern {
        id: row.get("id"),
        name: row.get("name"),
        memo: body.memo,
        tags: body.tags,
        reference: body.reference,
        filters: body.filters,
        bookmarks: body.bookmarks,
        snapshot: body.snapshot,
        saved_last_day: body.saved_last_day,
        revision: Revision(row.get("revision")),
        updated_at: UnixSeconds(row.get("updated_at")),
    })
}

pub(crate) async fn list_all_similar_patterns_in(conn: &mut SqliteConnection) -> Result<Vec<SimilarPattern>, StoreError> {
    let rows = sqlx::query("SELECT * FROM similar_patterns ORDER BY id").fetch_all(conn).await?;
    rows.iter().map(read_similar_pattern).collect()
}

pub async fn list_similar_patterns(db: &AppDb) -> Result<Vec<SimilarPattern>, StoreError> {
    let rows = sqlx::query("SELECT * FROM similar_patterns ORDER BY updated_at DESC, id").fetch_all(db.read()).await?;
    rows.iter().map(read_similar_pattern).collect()
}

pub async fn get_similar_pattern(db: &AppDb, id: &str) -> Result<Option<SimilarPattern>, StoreError> {
    let row = sqlx::query("SELECT * FROM similar_patterns WHERE id = ?").bind(id).fetch_optional(db.read()).await?;
    row.as_ref().map(read_similar_pattern).transpose()
}

pub async fn upsert_similar_pattern(db: &AppDb, input: SimilarPatternInput, now: UnixSeconds) -> Result<SimilarPattern, SimilarPatternError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM similar_patterns WHERE id = ?").bind(&input.id).fetch_optional(&mut *tx).await?;
    let tombstone = sync_log::tombstone_revision(&mut tx, DocumentKind::SimilarPattern, &input.id).await?;
    check_newer(stored.max(tombstone), input.revision)?;
    if stored.is_none() {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM similar_patterns").fetch_one(&mut *tx).await?;
        if count >= MAX_SIMILAR_PATTERNS as i64 {
            return Err(SimilarPatternError::LimitReached);
        }
    }
    store_similar_pattern(&mut tx, &input, now).await?;
    tx.commit().await?;
    Ok(input.saved_at(now))
}

pub(crate) async fn store_similar_pattern(tx: &mut SqliteConnection, input: &SimilarPatternInput, updated_at: UnixSeconds) -> Result<(), StoreError> {
    let stored_body = StoredBody {
        memo: input.memo.clone(),
        tags: input.tags.clone(),
        reference: input.reference.clone(),
        filters: input.filters,
        bookmarks: input.bookmarks.clone(),
        snapshot: input.snapshot.clone(),
        saved_last_day: input.saved_last_day,
    };
    let body = serde_json::to_string(&stored_body).expect("유사 패턴 본문은 언제나 직렬화된다");
    sqlx::query(
        "INSERT INTO similar_patterns (id, name, body, updated_at, revision) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, body = excluded.body, updated_at = excluded.updated_at, revision = excluded.revision",
    )
    .bind(&input.id)
    .bind(&input.name)
    .bind(body)
    .bind(updated_at.0)
    .bind(input.revision.0)
    .execute(&mut *tx)
    .await?;
    sync_log::saved(tx, DocumentKind::SimilarPattern, &input.id, input.revision.0).await?;
    Ok(())
}

pub async fn delete_similar_pattern_by_id(db: &AppDb, id: &str, now: UnixSeconds) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    let removed = sqlx::query("DELETE FROM similar_patterns WHERE id = ?").bind(id).execute(&mut *tx).await?.rows_affected();
    if removed > 0 {
        sync_log::deleted(&mut tx, DocumentKind::SimilarPattern, id, now.millis()).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) fn not_found(id: &str) -> ApiFailure {
    ApiFailure::new(ApiErrorCode::NotFound, format!("유사 패턴이 없습니다: {id}"))
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/setup/similar-patterns", get(list))
        .route("/api/setup/similar-patterns/{id}", get(read).put(save).delete(remove))
}

async fn list(State(st): State<Arc<AppState>>) -> Result<Json<Vec<SimilarPatternSummary>>, ApiFailure> {
    Ok(Json(list_similar_patterns(&st.db).await?.iter().map(SimilarPattern::summary).collect()))
}

async fn read(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<Json<SimilarPattern>, ApiFailure> {
    get_similar_pattern(&st.db, &id).await?.map(Json).ok_or_else(|| not_found(&id))
}

async fn save(State(st): State<Arc<AppState>>, Path(id): Path<String>, body: Body) -> Result<Json<SimilarPattern>, ApiFailure> {
    let input: SimilarPatternInput = read_json(body, SIMILAR_PATTERN_LIMIT, "유사 패턴 본문").await?;
    check_similar_pattern(&id, &input)?;
    let now = UnixSeconds(st.clock.now().unix());
    Ok(Json(upsert_similar_pattern(&st.db, input, now).await?))
}

async fn remove(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<StatusCode, ApiFailure> {
    let now = UnixSeconds(st.clock.now().unix());
    delete_similar_pattern_by_id(&st.db, &id, now).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use pattern::{Alignment, BarFeatures, BarPosition, CandleDirection, ComponentScores, Slope, TrendFrame};

    use super::*;

    fn sample_feature() -> BarFeatures {
        BarFeatures {
            body: 0.6,
            upper_tail: 0.2,
            lower_tail: 0.1,
            gap: 0.05,
            vol_ratio: 0.3,
            ma5_dist: 0.4,
            ma20_dist: 0.8,
            dir: CandleDirection::Up,
        }
    }

    fn sample_frame() -> TrendFrame {
        TrendFrame {
            alignment: Alignment::FullBullish,
            slope20: Slope::Up,
            slope60: Slope::Up,
            position: BarPosition::Above5,
        }
    }

    fn day(yyyymmdd: &str) -> KstDate {
        KstDate(domain::KstDate::parse_yyyymmdd(yyyymmdd).unwrap())
    }

    fn sample_bar(yyyymmdd: &str) -> PatternBar {
        PatternBar {
            date: day(yyyymmdd),
            open: 10_000.0,
            high: 10_400.0,
            low: 9_900.0,
            close: 10_300.0,
            volume: 100_000,
            ma5: Some(10_100.0),
            ma20: Some(9_800.0),
            ma60: Some(9_400.0),
            atr20: Some(300.0),
            vma20: Some(90_000.0),
        }
    }

    fn sample_input(id: &str, revision: i64) -> SimilarPatternInput {
        SimilarPatternInput {
            id: id.into(),
            name: "눌림목 20선 지지".into(),
            memo: "정배열 눌림 뒤 반등".into(),
            tags: vec!["정배열".into(), "20선 지지".into()],
            reference: SavedPatternRef {
                code: Some("005930".into()),
                name: Some("삼성전자".into()),
                start: Some(day("20261001")),
                end: Some(day("20261005")),
                market: Some(Market::Kospi),
                bar_count: 3,
                features: vec![sample_feature(); 3],
                frame: sample_frame(),
                bars: vec![sample_bar("20260930"), sample_bar("20261001"), sample_bar("20261002"), sample_bar("20261005")],
                core_start_index: 1,
            },
            filters: SimilarWindowFilters::default(),
            bookmarks: vec![SavedPatternBookmark {
                code: "000660".into(),
                end: day("20260827"),
                score: 84.5,
            }],
            snapshot: vec![SavedPatternSnapshotItem {
                code: "000660".into(),
                name: "SK하이닉스".into(),
                start: day("20260825"),
                end: day("20260827"),
                score: 84.5,
                components: ComponentScores { body: 88.0, tail: 80.0, gap: 79.0, ma_position: None, volume: None },
                dtw_shift: 0,
                dir_mismatches: 0,
                frame: sample_frame(),
                core_start_index: 1,
                last_bar_label: Some("20선 지지 양봉".into()),
                mini_bars: vec![
                    SavedMiniBar { o: -0.2, h: 0.3, l: -0.4, c: 0.0 },
                    SavedMiniBar { o: 0.0, h: 0.8, l: -0.1, c: 0.6 },
                ],
            }],
            saved_last_day: Some(day("20261005")),
            revision: Revision(revision),
        }
    }

    async fn db() -> (tempfile::TempDir, AppDb) {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        (dir, db)
    }

    #[test]
    fn shape_check_validates_id_name_tags_features_and_scores() {
        assert_eq!(check_similar_pattern("P1", &sample_input("P1", 1)), Ok(()));
        assert!(check_similar_pattern("P2", &sample_input("P1", 1)).is_err());
        assert!(check_similar_pattern("a b", &sample_input("a b", 1)).is_err());
        for bad_name in ["", " 앞공백", "a\0b", &"가".repeat(MAX_SIMILAR_PATTERN_NAME_CHARS + 1)] {
            let mut input = sample_input("P1", 1);
            input.name = bad_name.into();
            assert!(check_similar_pattern("P1", &input).is_err(), "{bad_name:?}");
        }
        let mut nul_memo = sample_input("P1", 1);
        nul_memo.memo = "정상\0메모".into();
        assert!(check_similar_pattern("P1", &nul_memo).is_err());

        let mut nul_tag = sample_input("P1", 1);
        nul_tag.tags = vec!["정\0배열".into()];
        assert!(check_similar_pattern("P1", &nul_tag).is_err());
        let mut bad_memo = sample_input("P1", 1);
        bad_memo.memo = "가".repeat(MAX_SIMILAR_PATTERN_MEMO_CHARS + 1);
        assert!(check_similar_pattern("P1", &bad_memo).is_err());

        let mut dup_tags = sample_input("P1", 1);
        dup_tags.tags = vec!["정배열".into(), "정배열".into()];
        assert!(check_similar_pattern("P1", &dup_tags).is_err());

        let mut too_many_tags = sample_input("P1", 1);
        too_many_tags.tags = (0..=MAX_SIMILAR_PATTERN_TAGS).map(|i| format!("태그{i}")).collect();
        assert!(check_similar_pattern("P1", &too_many_tags).is_err());

        let mut mismatched_len = sample_input("P1", 1);
        mismatched_len.reference.bar_count = 4;
        assert!(check_similar_pattern("P1", &mismatched_len).is_err());

        let mut too_short = sample_input("P1", 1);
        too_short.reference.bar_count = 2;
        too_short.reference.features.truncate(2);
        assert!(check_similar_pattern("P1", &too_short).is_err());

        let mut nan_feat = sample_input("P1", 1);
        nan_feat.reference.features[0].body = f32::NAN;
        assert!(check_similar_pattern("P1", &nan_feat).is_err());

        let mut bad_score = sample_input("P1", 1);
        bad_score.bookmarks[0].score = 101.0;
        assert!(check_similar_pattern("P1", &bad_score).is_err());

        assert!(check_similar_pattern("P1", &sample_input("P1", -1)).is_err());

        let mut full_snapshot = sample_input("P1", 1);
        let mut item = full_snapshot.snapshot[0].clone();
        item.mini_bars = vec![SavedMiniBar { o: 0.1, h: 0.3, l: -0.2, c: 0.2 }; MAX_SIMILAR_PATTERN_PREVIEW_BARS];
        full_snapshot.snapshot = (0..MAX_SIMILAR_PATTERN_SNAPSHOT)
            .map(|i| {
                let mut copy = item.clone();
                copy.code = format!("{:06}", 100_000 + i);
                copy
            })
            .collect();
        let mut near_limit = full_snapshot.clone();
        near_limit.reference.features = (0..MAX_WINDOW_BARS)
            .map(|_| PatternBarFeature {
                body: 0.1_f32,
                upper_tail: 0.2_f32,
                lower_tail: 0.3_f32,
                gap: 0.1_f32,
                vol_ratio: 0.2_f32,
                ma5_dist: 0.3_f32,
                ma20_dist: 0.7_f32,
                dir: CandleDirection::Up,
            })
            .collect();
        near_limit.reference.bar_count = MAX_WINDOW_BARS as u32;
        near_limit.reference.bars = vec![near_limit.reference.bars[0].clone(); MAX_SIMILAR_PATTERN_PREVIEW_BARS];
        near_limit.reference.core_start_index = 0;
        let wire_len = serde_json::to_string(&near_limit).unwrap().len();
        assert!(wire_len < SIMILAR_PATTERN_LIMIT);
        assert_eq!(check_similar_pattern("P1", &near_limit), Ok(()));
    }

    #[tokio::test]
    async fn out_of_range_revision_is_refused_and_delete_clears_push_refusals() {
        assert!(matches!(check_similar_pattern("MAX-REV", &sample_input("MAX-REV", i64::MAX)), Err(Refusal::Invalid(_))));
        assert_eq!(check_similar_pattern("SAFE-REV", &sample_input("SAFE-REV", MAX_SIMILAR_PATTERN_REVISION)), Ok(()));
        let (_dir, db) = db().await;
        upsert_similar_pattern(&db, sample_input("SAFE-REV", MAX_SIMILAR_PATTERN_REVISION), UnixSeconds(100)).await.unwrap();
        upsert_similar_pattern(&db, sample_input("REFUSED-1", 50), UnixSeconds(100)).await.unwrap();
        {
            let mut tx = db.begin_write().await.unwrap();
            sync_log::refuse(&mut tx, DocumentKind::SimilarPattern, "REFUSED-1", 50, sync_log::Direction::Push, "상한 초과").await.unwrap();
            tx.commit().await.unwrap();
        }
        delete_similar_pattern_by_id(&db, "SAFE-REV", UnixSeconds(200)).await.unwrap();
        assert_eq!(get_similar_pattern(&db, "SAFE-REV").await.unwrap(), None);
        let mut conn = db.read().acquire().await.unwrap();
        let pending = sync_log::pending(&mut conn).await.unwrap();
        let sim_pending: Vec<_> = pending.iter().filter(|e| e.kind == DocumentKind::SimilarPattern).collect();
        assert_eq!(sim_pending.len(), 2);
        assert!(pending[0].deleted && pending[0].id == "SAFE-REV" && pending[0].revision == MAX_SIMILAR_PATTERN_REVISION + 1);
        assert!(!sim_pending[1].deleted && sim_pending[1].id == "REFUSED-1");
    }

    #[tokio::test]
    async fn saved_similar_patterns_list_newest_first_refuse_stale_and_enforce_account_cap() {
        let (_dir, db) = db().await;
        upsert_similar_pattern(&db, sample_input("P1", 10), UnixSeconds(100)).await.unwrap();
        upsert_similar_pattern(&db, sample_input("P2", 11), UnixSeconds(200)).await.unwrap();
        let listed: Vec<SimilarPatternSummary> = list_similar_patterns(&db).await.unwrap().iter().map(SimilarPattern::summary).collect();
        assert_eq!(listed.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["P2", "P1"]);
        assert_eq!(listed[0].bookmark_count, 1);
        assert_eq!(listed[0].snapshot_count, 1);

        assert!(matches!(upsert_similar_pattern(&db, sample_input("P1", 10), UnixSeconds(300)).await, Err(SimilarPatternError::Store(StoreError::Stale(Revision(10))))));
        delete_similar_pattern_by_id(&db, "P1", UnixSeconds(400)).await.unwrap();
        assert_eq!(get_similar_pattern(&db, "P1").await.unwrap(), None);
        assert!(matches!(upsert_similar_pattern(&db, sample_input("P1", 11), UnixSeconds(500)).await, Err(SimilarPatternError::Store(StoreError::Stale(_)))));
        assert!(upsert_similar_pattern(&db, sample_input("P1", 400_001), UnixSeconds(500)).await.is_ok());

        for i in 3..=MAX_SIMILAR_PATTERNS {
            upsert_similar_pattern(&db, sample_input(&format!("CAP-{i}"), 1), UnixSeconds(600)).await.unwrap();
        }
        assert!(matches!(upsert_similar_pattern(&db, sample_input("CAP-OVER", 1), UnixSeconds(601)).await, Err(SimilarPatternError::LimitReached)));
        assert!(upsert_similar_pattern(&db, sample_input("P2", 12), UnixSeconds(602)).await.is_ok());
    }
}
