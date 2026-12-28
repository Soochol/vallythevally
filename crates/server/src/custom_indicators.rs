use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::get;
use serde::{Deserialize, Deserializer, Serialize};
use setup::{CUSTOM_INDICATOR_LIMIT, CUSTOM_INDICATOR_SOURCE_LIMIT, DocumentKind, MAX_CUSTOM_INDICATORS};
use sqlx::Row;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteRow;
use ts_rs::TS;

use crate::api::{ApiErrorCode, Revision, UnixSeconds};
use crate::db::AppDb;
use crate::http::{ApiFailure, AppState};
use crate::setup_documents::Refusal;
use crate::user_routes::read_json;
use crate::userdata::{StoreError, check_newer, corrupt};

pub const MAX_CUSTOM_INDICATOR_NAME_CHARS: usize = 40;
pub const MAX_CUSTOM_INDICATOR_DESCRIPTION_CHARS: usize = 80;
pub const MAX_CUSTOM_INDICATOR_PLOTS: usize = 16;
pub const MAX_CUSTOM_INDICATOR_COLOR_BYTES: usize = 64;
const MAX_CUSTOM_INDICATOR_REVISION: i64 = (1_i64 << 53) - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum CustomIndicatorPlace {
    Price,
    Own,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum CustomIndicatorPlotView {
    Line,
    Bar,
    Area,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum CustomIndicatorPlotDash {
    Solid,
    Dashed,
    Dotted,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CustomIndicatorPlotLook {
    pub label: String,
    pub color: Option<String>,
    pub width: Option<f64>,
    pub view: Option<CustomIndicatorPlotView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dashed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dash: Option<CustomIndicatorPlotDash>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CustomIndicatorLook {
    pub place: Option<CustomIndicatorPlace>,
    pub plots: Vec<CustomIndicatorPlotLook>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CustomIndicatorInput {
    pub id: String,
    pub name: String,
    pub source: String,
    pub look: CustomIndicatorLook,
    pub revision: Revision,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "blank_as_none")]
    #[ts(optional)]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "blank_as_none")]
    #[ts(optional)]
    pub origin_source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CustomIndicator {
    pub id: String,
    pub name: String,
    pub source: String,
    pub look: CustomIndicatorLook,
    pub revision: Revision,
    pub updated_at: UnixSeconds,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "blank_as_none")]
    #[ts(optional)]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "blank_as_none")]
    #[ts(optional)]
    pub origin_source: Option<String>,
}

fn blank_as_none<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    Ok(Option::<String>::deserialize(deserializer)?.filter(|text| !text.is_empty()))
}

impl CustomIndicatorInput {
    pub fn saved_at(self, updated_at: UnixSeconds) -> CustomIndicator {
        let CustomIndicatorInput { id, name, source, look, revision, description, origin_source } = self;
        CustomIndicator { id, name, source, look, revision, updated_at, description, origin_source }
    }
}

impl CustomIndicator {
    pub fn input(&self) -> CustomIndicatorInput {
        let CustomIndicator { id, name, source, look, revision, updated_at: _, description, origin_source } = self.clone();
        CustomIndicatorInput { id, name, source, look, revision, description, origin_source }
    }
}

#[derive(Debug)]
pub enum CustomIndicatorError {
    LimitReached,
    Store(StoreError),
}

impl From<StoreError> for CustomIndicatorError {
    fn from(e: StoreError) -> Self {
        CustomIndicatorError::Store(e)
    }
}

impl From<sqlx::Error> for CustomIndicatorError {
    fn from(e: sqlx::Error) -> Self {
        CustomIndicatorError::Store(StoreError::from(e))
    }
}

impl From<CustomIndicatorError> for ApiFailure {
    fn from(e: CustomIndicatorError) -> Self {
        match e {
            CustomIndicatorError::LimitReached => ApiFailure::new(ApiErrorCode::PayloadTooLarge, limit_reached_message()),
            CustomIndicatorError::Store(store) => ApiFailure::from(store),
        }
    }
}

pub(crate) fn limit_reached_message() -> String {
    format!("내 지표는 최대 {MAX_CUSTOM_INDICATORS}개까지 저장할 수 있습니다")
}

fn invalid(why: impl Into<String>) -> Refusal {
    Refusal::Invalid(why.into())
}

pub(crate) fn check_custom_indicator(path_id: &str, input: &CustomIndicatorInput) -> Result<(), Refusal> {
    if !DocumentKind::CustomIndicator.accepts_id(path_id) {
        return Err(invalid(format!("지표 id는 영문자·숫자·`-`·`_`로 1~64바이트여야 합니다: {path_id}")));
    }
    if input.id != path_id {
        return Err(invalid(format!("주소의 id({path_id})와 본문의 id({})가 다릅니다", input.id)));
    }
    if input.revision.0 < 0 || input.revision.0 > MAX_CUSTOM_INDICATOR_REVISION {
        return Err(invalid(format!("revision은 0..={MAX_CUSTOM_INDICATOR_REVISION} 범위여야 합니다: {}", input.revision.0)));
    }
    let name = input.name.trim();
    if name.is_empty() || name != input.name || name.contains('\0') || name.chars().count() > MAX_CUSTOM_INDICATOR_NAME_CHARS {
        return Err(invalid(format!("지표 이름은 앞뒤 공백·NUL 문자 없이 1~{MAX_CUSTOM_INDICATOR_NAME_CHARS}자여야 합니다: {:?}", input.name)));
    }
    if input.source.len() > CUSTOM_INDICATOR_SOURCE_LIMIT {
        return Err(Refusal::TooLarge { what: "지표 코드", limit: CUSTOM_INDICATOR_SOURCE_LIMIT });
    }
    if let Some(description) = &input.description
        && (description.trim() != description || description.contains(['\0', '\n', '\r', '\u{2028}', '\u{2029}']) || description.chars().count() > MAX_CUSTOM_INDICATOR_DESCRIPTION_CHARS)
    {
        return Err(invalid(format!("지표 설명은 앞뒤 공백·NUL 문자·줄바꿈 없이 {MAX_CUSTOM_INDICATOR_DESCRIPTION_CHARS}자 이하여야 합니다: {description:?}")));
    }
    if input.origin_source.as_ref().is_some_and(|origin| origin.len() > CUSTOM_INDICATOR_SOURCE_LIMIT) {
        return Err(Refusal::TooLarge { what: "복사했을 때의 지표 코드", limit: CUSTOM_INDICATOR_SOURCE_LIMIT });
    }
    if input.look.plots.len() > MAX_CUSTOM_INDICATOR_PLOTS {
        return Err(invalid(format!("선 모양은 최대 {MAX_CUSTOM_INDICATOR_PLOTS}개까지 저장할 수 있습니다")));
    }
    if input.look.plots.iter().filter_map(|plot| plot.color.as_ref()).any(|color| color.len() > MAX_CUSTOM_INDICATOR_COLOR_BYTES) {
        return Err(invalid(format!("선 색은 {MAX_CUSTOM_INDICATOR_COLOR_BYTES}바이트 이하여야 합니다")));
    }
    let size = serde_json::to_string(input).map_err(|e| invalid(format!("지표 본문을 직렬화할 수 없습니다: {e}")))?.len();
    if size > CUSTOM_INDICATOR_LIMIT {
        return Err(Refusal::TooLarge { what: "지표 본문", limit: CUSTOM_INDICATOR_LIMIT });
    }
    Ok(())
}

fn read_custom_indicator(row: &SqliteRow) -> Result<CustomIndicator, StoreError> {
    let look: String = row.get("look");
    Ok(CustomIndicator {
        id: row.get("id"),
        name: row.get("name"),
        source: row.get("source"),
        look: serde_json::from_str(&look).map_err(|e| corrupt("custom_indicators.look", e))?,
        revision: Revision(row.get("revision")),
        updated_at: UnixSeconds(row.get("updated_at")),
        description: row.get("description"),
        origin_source: row.get("origin_source"),
    })
}

pub(crate) async fn list_all_custom_indicators_in(conn: &mut SqliteConnection) -> Result<Vec<CustomIndicator>, StoreError> {
    let rows = sqlx::query("SELECT * FROM custom_indicators ORDER BY id").fetch_all(conn).await?;
    rows.iter().map(read_custom_indicator).collect()
}

pub async fn list_custom_indicators(db: &AppDb) -> Result<Vec<CustomIndicator>, StoreError> {
    let rows = sqlx::query("SELECT * FROM custom_indicators ORDER BY updated_at DESC, id").fetch_all(db.read()).await?;
    rows.iter().map(read_custom_indicator).collect()
}

pub async fn get_custom_indicator(db: &AppDb, id: &str) -> Result<Option<CustomIndicator>, StoreError> {
    let row = sqlx::query("SELECT * FROM custom_indicators WHERE id = ?").bind(id).fetch_optional(db.read()).await?;
    row.as_ref().map(read_custom_indicator).transpose()
}

pub async fn upsert_custom_indicator(db: &AppDb, input: CustomIndicatorInput, now: UnixSeconds) -> Result<CustomIndicator, CustomIndicatorError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM custom_indicators WHERE id = ?").bind(&input.id).fetch_optional(&mut *tx).await?;
    check_newer(stored, input.revision)?;
    if stored.is_none() {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM custom_indicators").fetch_one(&mut *tx).await?;
        if count >= MAX_CUSTOM_INDICATORS as i64 {
            return Err(CustomIndicatorError::LimitReached);
        }
    }
    store_custom_indicator(&mut tx, &input, now).await?;
    tx.commit().await?;
    Ok(input.saved_at(now))
}

pub(crate) async fn store_custom_indicator(tx: &mut SqliteConnection, input: &CustomIndicatorInput, updated_at: UnixSeconds) -> Result<(), StoreError> {
    let look = serde_json::to_string(&input.look).expect("지표 모양은 언제나 직렬화된다");
    sqlx::query(
        "INSERT INTO custom_indicators (id, name, source, look, updated_at, revision, description, origin_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, source = excluded.source, look = excluded.look, updated_at = excluded.updated_at, revision = excluded.revision, description = excluded.description, origin_source = excluded.origin_source",
    )
    .bind(&input.id)
    .bind(&input.name)
    .bind(&input.source)
    .bind(look)
    .bind(updated_at.0)
    .bind(input.revision.0)
    .bind(&input.description)
    .bind(&input.origin_source)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub async fn delete_custom_indicator_by_id(db: &AppDb, id: &str) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    sqlx::query("DELETE FROM custom_indicators WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) fn not_found(id: &str) -> ApiFailure {
    ApiFailure::new(ApiErrorCode::NotFound, format!("내 지표가 없습니다: {id}"))
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/setup/custom-indicators", get(list))
        .route("/api/setup/custom-indicators/{id}", get(read).put(save).delete(remove))
}

async fn list(State(st): State<Arc<AppState>>) -> Result<Json<Vec<CustomIndicator>>, ApiFailure> {
    Ok(Json(list_custom_indicators(&st.db).await?))
}

async fn read(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<Json<CustomIndicator>, ApiFailure> {
    get_custom_indicator(&st.db, &id).await?.map(Json).ok_or_else(|| not_found(&id))
}

async fn save(State(st): State<Arc<AppState>>, Path(id): Path<String>, body: Body) -> Result<Json<CustomIndicator>, ApiFailure> {
    let input: CustomIndicatorInput = read_json(body, CUSTOM_INDICATOR_LIMIT, "지표 본문").await?;
    check_custom_indicator(&id, &input)?;
    let now = UnixSeconds(st.clock.now().unix());
    Ok(Json(upsert_custom_indicator(&st.db, input, now).await?))
}

async fn remove(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<StatusCode, ApiFailure> {
    delete_custom_indicator_by_id(&st.db, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(id: &str, source: &str, revision: i64) -> CustomIndicatorInput {
        let plot = CustomIndicatorPlotLook { label: "이평".into(), color: Some("#fa0".into()), width: Some(1.5), view: Some(CustomIndicatorPlotView::Line), dashed: None, dash: None };
        let look = CustomIndicatorLook { place: Some(CustomIndicatorPlace::Price), plots: vec![plot] };
        CustomIndicatorInput { id: id.into(), name: "내 이평".into(), source: source.into(), look, revision: Revision(revision), description: None, origin_source: None }
    }

    async fn db() -> (tempfile::TempDir, AppDb) {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::test_at(&dir.path().join("vally.db")).await;
        (dir, db)
    }

    #[test]
    fn the_shape_check_refuses_a_bad_id_name_size_or_look_but_not_a_compile_error() {
        assert_eq!(check_custom_indicator("I1", &input("I1", "import os", 1)), Ok(()));
        assert!(check_custom_indicator("I2", &input("I1", "", 1)).is_err());
        assert!(check_custom_indicator("a b", &input("a b", "", 1)).is_err());
        assert!(check_custom_indicator("I1", &input("I1", "", -1)).is_err());
        for name in ["", " 앞 공백", "a\0b", &"가".repeat(MAX_CUSTOM_INDICATOR_NAME_CHARS + 1)] {
            assert!(check_custom_indicator("I1", &CustomIndicatorInput { name: name.into(), ..input("I1", "", 1) }).is_err(), "{name:?}");
        }
        assert!(check_custom_indicator("I1", &input("I1", &"x".repeat(CUSTOM_INDICATOR_SOURCE_LIMIT), 1)).is_ok());
        assert!(check_custom_indicator("I1", &input("I1", &"\"".repeat(CUSTOM_INDICATOR_SOURCE_LIMIT), 1)).is_ok());
        assert_eq!(check_custom_indicator("I1", &input("I1", &"x".repeat(CUSTOM_INDICATOR_SOURCE_LIMIT + 1), 1)), Err(Refusal::TooLarge { what: "지표 코드", limit: CUSTOM_INDICATOR_SOURCE_LIMIT }));
        let mut many = input("I1", "", 1);
        many.look.plots = vec![many.look.plots[0].clone(); MAX_CUSTOM_INDICATOR_PLOTS + 1];
        assert!(check_custom_indicator("I1", &many).is_err());
        let mut long_color = input("I1", "", 1);
        long_color.look.plots[0].color = Some("a".repeat(MAX_CUSTOM_INDICATOR_COLOR_BYTES + 1));
        assert!(check_custom_indicator("I1", &long_color).is_err());
    }

    #[tokio::test]
    async fn a_saved_indicator_keeps_its_look_refuses_an_older_revision_and_comes_back_after_delete() {
        let (_dir, db) = db().await;
        upsert_custom_indicator(&db, input("A", "plot(close, \"종가\")", 10), UnixSeconds(100)).await.unwrap();
        upsert_custom_indicator(&db, input("B", "", 11), UnixSeconds(200)).await.unwrap();
        let listed = list_custom_indicators(&db).await.unwrap();
        assert_eq!(listed.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["B", "A"]);
        assert_eq!(listed[1], input("A", "plot(close, \"종가\")", 10).saved_at(UnixSeconds(100)));
        assert!(matches!(upsert_custom_indicator(&db, input("A", "", 10), UnixSeconds(300)).await, Err(CustomIndicatorError::Store(StoreError::Stale(Revision(10))))));
        delete_custom_indicator_by_id(&db, "A").await.unwrap();
        assert_eq!(get_custom_indicator(&db, "A").await.unwrap(), None);
        upsert_custom_indicator(&db, input("A", "", 11), UnixSeconds(500)).await.unwrap();
        assert_eq!(get_custom_indicator(&db, "A").await.unwrap().map(|i| i.revision), Some(Revision(11)));
    }

    #[tokio::test]
    async fn a_description_and_the_copied_code_survive_reading_and_listing_and_a_save_without_them_clears_them() {
        let (_dir, db) = db().await;
        let written = CustomIndicatorInput { description: Some("20일 이평".into()), origin_source: Some("plot(close, \"종가\")\n".into()), ..input("A", "", 1) };
        upsert_custom_indicator(&db, written.clone(), UnixSeconds(1)).await.unwrap();
        assert_eq!(get_custom_indicator(&db, "A").await.unwrap(), Some(written.clone().saved_at(UnixSeconds(1))));
        assert_eq!(list_custom_indicators(&db).await.unwrap(), [written.saved_at(UnixSeconds(1))]);
        upsert_custom_indicator(&db, input("A", "", 2), UnixSeconds(2)).await.unwrap();
        assert_eq!(get_custom_indicator(&db, "A").await.unwrap(), Some(input("A", "", 2).saved_at(UnixSeconds(2))));
    }

    #[test]
    fn a_body_without_the_new_fields_reads_and_answers_exactly_as_before_and_blank_means_absent() {
        let old = r#"{"id":"A","name":"이평","source":"","look":{"place":null,"plots":[]},"revision":1}"#;
        let read: CustomIndicatorInput = serde_json::from_str(old).unwrap();
        assert_eq!(serde_json::to_string(&read).unwrap(), old);
        assert_eq!(serde_json::to_string(&read.clone().saved_at(UnixSeconds(9))).unwrap(), old.replace("\"revision\":1", "\"revision\":1,\"updatedAt\":9"));
        let blank: CustomIndicatorInput = serde_json::from_str(&old.replace("\"revision\":1", "\"revision\":1,\"description\":\"\",\"originSource\":\"\"")).unwrap();
        assert_eq!(blank, read);
    }

    #[test]
    fn a_long_or_multiline_description_and_long_copied_code_are_refused_and_two_full_codes_fit() {
        let described = |description: String| CustomIndicatorInput { description: Some(description), ..input("A", "", 1) };
        assert_eq!(check_custom_indicator("A", &described("가".repeat(MAX_CUSTOM_INDICATOR_DESCRIPTION_CHARS))), Ok(()));
        for bad in [" 앞", "뒤 ", "두\n줄", "두\r줄", "두\u{2028}줄", "a\0b", &"가".repeat(MAX_CUSTOM_INDICATOR_DESCRIPTION_CHARS + 1)] {
            assert!(check_custom_indicator("A", &described(bad.into())).is_err(), "{bad:?}");
        }
        let full = "\"".repeat(CUSTOM_INDICATOR_SOURCE_LIMIT);
        let both = CustomIndicatorInput { origin_source: Some(full.clone()), ..input("A", &full, 1) };
        assert_eq!(check_custom_indicator("A", &both), Ok(()));
        let over = CustomIndicatorInput { origin_source: Some("x".repeat(CUSTOM_INDICATOR_SOURCE_LIMIT + 1)), ..input("A", "", 1) };
        assert_eq!(check_custom_indicator("A", &over), Err(Refusal::TooLarge { what: "복사했을 때의 지표 코드", limit: CUSTOM_INDICATOR_SOURCE_LIMIT }));
    }

    #[tokio::test]
    async fn a_saved_look_keeps_how_each_line_is_dashed() {
        let (_dir, db) = db().await;
        let look = serde_json::json!({ "place": null, "plots": [{ "label": "후행", "color": null, "width": 1.2, "view": null, "dashed": true }, { "label": "상단", "color": null, "width": 1.0, "view": null, "dash": "dotted" }] });
        let dashed = CustomIndicatorInput { look: serde_json::from_value(look.clone()).unwrap(), ..input("A", "", 1) };
        upsert_custom_indicator(&db, dashed, UnixSeconds(1)).await.unwrap();
        let saved = get_custom_indicator(&db, "A").await.unwrap().unwrap();
        assert_eq!(serde_json::to_value(saved.look).unwrap(), look);
    }

    #[tokio::test]
    async fn the_hundred_and_first_indicator_is_refused_while_existing_ones_stay_editable() {
        let (_dir, db) = db().await;
        for index in 0..MAX_CUSTOM_INDICATORS {
            upsert_custom_indicator(&db, input(&format!("I{index}"), "", 1), UnixSeconds(1)).await.unwrap();
        }
        assert!(matches!(upsert_custom_indicator(&db, input("over", "", 1), UnixSeconds(2)).await, Err(CustomIndicatorError::LimitReached)));
        upsert_custom_indicator(&db, input("I0", "", 2), UnixSeconds(3)).await.unwrap();
        delete_custom_indicator_by_id(&db, "I1").await.unwrap();
        upsert_custom_indicator(&db, input("over", "", 1), UnixSeconds(4)).await.unwrap();
    }
}
