use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::get;
use serde::{Deserialize, Serialize};
use setup::{DocumentKind, STRATEGY_LIMIT, STRATEGY_SOURCE_LIMIT};
use sqlx::Row;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteRow;
use ts_rs::TS;

use crate::api::{ApiErrorCode, Revision, UnixSeconds};
use crate::db::AppDb;
use crate::http::{ApiFailure, AppState};
use crate::setup_documents::{MAX_SCREEN_ID_BYTES, MAX_SCREEN_NAME_CHARS, Refusal};
use crate::user_routes::read_json;
use crate::userdata::{StoreError, check_newer, corrupt};

pub const MAX_STRATEGY_NAME_CHARS: usize = 40;
pub const MAX_LEFT_OUT: usize = 16;
pub const MAX_LEFT_OUT_REASON_CHARS: usize = 500;
const MAX_ORIGIN_NAME_BYTES: usize = 256;
const MAX_FINGERPRINT_BYTES: usize = 64;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StrategyRun {
    pub cagr: Option<f64>,
    pub max_drawdown: f64,
    pub sharpe: Option<f64>,
    pub trades: u32,
    #[ts(type = "number")]
    pub generation: u64,
    pub ran_at: UnixSeconds,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LeftOutCondition {
    pub condition: Option<u32>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StrategyOrigin {
    pub screen_id: String,
    pub name: String,
    pub fingerprint: String,
    pub source: String,
    pub left_out: Vec<LeftOutCondition>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StrategyInput {
    pub id: String,
    pub name: String,
    pub source: String,
    pub last_run: Option<StrategyRun>,
    pub revision: Revision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub origin: Option<StrategyOrigin>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Strategy {
    pub id: String,
    pub name: String,
    pub source: String,
    pub last_run: Option<StrategyRun>,
    pub revision: Revision,
    pub updated_at: UnixSeconds,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub origin: Option<StrategyOrigin>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StrategySummary {
    pub id: String,
    pub name: String,
    pub last_run: Option<StrategyRun>,
    pub revision: Revision,
    pub updated_at: UnixSeconds,
    pub compiles: bool,
}

impl StrategyInput {
    pub fn saved_at(self, updated_at: UnixSeconds) -> Strategy {
        let StrategyInput { id, name, source, last_run, revision, origin } = self;
        Strategy { id, name, source, last_run, revision, updated_at, origin }
    }
}

impl Strategy {
    pub fn input(&self) -> StrategyInput {
        StrategyInput { id: self.id.clone(), name: self.name.clone(), source: self.source.clone(), last_run: self.last_run.clone(), revision: self.revision, origin: self.origin.clone() }
    }

    pub fn summary(&self) -> StrategySummary {
        StrategySummary { id: self.id.clone(), name: self.name.clone(), last_run: self.last_run.clone(), revision: self.revision, updated_at: self.updated_at, compiles: script::compile(&self.source).is_ok() }
    }
}

fn invalid(why: impl Into<String>) -> Refusal {
    Refusal::Invalid(why.into())
}

pub(crate) fn check_strategy(path_id: &str, input: &StrategyInput) -> Result<(), Refusal> {
    if !DocumentKind::Strategy.accepts_id(path_id) {
        return Err(invalid(format!("전략 id는 영문자·숫자·`-`·`_`로 1~64바이트여야 합니다: {path_id}")));
    }
    if input.id != path_id {
        return Err(invalid(format!("주소의 id({path_id})와 본문의 id({})가 다릅니다", input.id)));
    }
    let name = input.name.trim();
    if name.is_empty() || name != input.name || name.chars().count() > MAX_STRATEGY_NAME_CHARS {
        return Err(invalid(format!("전략 이름은 앞뒤 공백 없이 1~{MAX_STRATEGY_NAME_CHARS}자여야 합니다: {:?}", input.name)));
    }
    if input.source.len() > STRATEGY_SOURCE_LIMIT {
        return Err(Refusal::TooLarge { what: "전략 코드", limit: STRATEGY_SOURCE_LIMIT });
    }
    if let Some(run) = &input.last_run {
        let finite = run.cagr.is_none_or(f64::is_finite) && run.max_drawdown.is_finite() && run.sharpe.is_none_or(f64::is_finite);
        if !finite {
            return Err(invalid("마지막 실행 요약의 수는 유한한 수여야 합니다"));
        }
    }
    input.origin.as_ref().map_or(Ok(()), check_origin)
}

fn check_origin(origin: &StrategyOrigin) -> Result<(), Refusal> {
    if !(1..=MAX_SCREEN_ID_BYTES).contains(&origin.screen_id.len()) {
        return Err(invalid(format!("가져온 조건식의 id는 1~{MAX_SCREEN_ID_BYTES}바이트여야 합니다")));
    }
    let name = origin.name.trim().chars().count();
    if !(1..=MAX_SCREEN_NAME_CHARS).contains(&name) || origin.name.len() > MAX_ORIGIN_NAME_BYTES {
        return Err(invalid(format!("가져온 조건식의 이름은 공백을 빼고 1~{MAX_SCREEN_NAME_CHARS}자여야 합니다")));
    }
    if !(1..=MAX_FINGERPRINT_BYTES).contains(&origin.fingerprint.len()) {
        return Err(invalid(format!("가져온 조건식의 지문은 1~{MAX_FINGERPRINT_BYTES}바이트여야 합니다")));
    }
    if origin.source.len() > STRATEGY_SOURCE_LIMIT {
        return Err(Refusal::TooLarge { what: "가져온 전략 코드", limit: STRATEGY_SOURCE_LIMIT });
    }
    if origin.left_out.len() > MAX_LEFT_OUT || origin.left_out.iter().any(|left| left.reason.chars().count() > MAX_LEFT_OUT_REASON_CHARS) {
        return Err(invalid(format!("옮기지 못한 조건은 {MAX_LEFT_OUT}개까지, 이유는 {MAX_LEFT_OUT_REASON_CHARS}자까지 담을 수 있습니다")));
    }
    Ok(())
}

fn read_strategy(row: &SqliteRow) -> Result<Strategy, StoreError> {
    let last_run: Option<String> = row.get("last_run");
    let origin: Option<String> = row.get("origin");
    Ok(Strategy {
        id: row.get("id"),
        name: row.get("name"),
        source: row.get("source"),
        last_run: last_run.map(|text| serde_json::from_str(&text).map_err(|e| corrupt("last_run", e))).transpose()?,
        revision: Revision(row.get("revision")),
        updated_at: UnixSeconds(row.get("updated_at")),
        origin: origin.map(|text| serde_json::from_str(&text).map_err(|e| corrupt("origin", e))).transpose()?,
    })
}

pub(crate) async fn list_all_strategies_in(conn: &mut SqliteConnection) -> Result<Vec<Strategy>, StoreError> {
    let rows = sqlx::query("SELECT * FROM strategies ORDER BY id").fetch_all(conn).await?;
    rows.iter().map(read_strategy).collect()
}

pub async fn list_strategies(db: &AppDb) -> Result<Vec<Strategy>, StoreError> {
    let rows = sqlx::query("SELECT * FROM strategies ORDER BY updated_at DESC, id").fetch_all(db.read()).await?;
    rows.iter().map(read_strategy).collect()
}

pub async fn get_strategy(db: &AppDb, id: &str) -> Result<Option<Strategy>, StoreError> {
    let row = sqlx::query("SELECT * FROM strategies WHERE id = ?").bind(id).fetch_optional(db.read()).await?;
    row.as_ref().map(read_strategy).transpose()
}

pub async fn upsert_strategy(db: &AppDb, input: StrategyInput, now: UnixSeconds) -> Result<Strategy, StoreError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM strategies WHERE id = ?").bind(&input.id).fetch_optional(&mut *tx).await?;
    check_newer(stored, input.revision)?;
    store_strategy(&mut tx, &input, now).await?;
    tx.commit().await?;
    Ok(input.saved_at(now))
}

pub(crate) async fn store_strategy(tx: &mut SqliteConnection, input: &StrategyInput, updated_at: UnixSeconds) -> Result<(), StoreError> {
    let last_run = input.last_run.as_ref().map(|run| serde_json::to_string(run).expect("실행 요약은 언제나 직렬화된다"));
    let origin = input.origin.as_ref().map(|origin| serde_json::to_string(origin).expect("가져온 조건식은 언제나 직렬화된다"));
    sqlx::query(
        "INSERT INTO strategies (id, name, source, last_run, updated_at, revision, origin) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, source = excluded.source, last_run = excluded.last_run, updated_at = excluded.updated_at, revision = excluded.revision, origin = excluded.origin",
    )
    .bind(&input.id)
    .bind(&input.name)
    .bind(&input.source)
    .bind(last_run)
    .bind(updated_at.0)
    .bind(input.revision.0)
    .bind(origin)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub async fn delete_strategy_by_id(db: &AppDb, id: &str, _now: UnixSeconds) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    sqlx::query("DELETE FROM strategies WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) fn not_found(id: &str) -> ApiFailure {
    ApiFailure::new(ApiErrorCode::NotFound, format!("전략이 없습니다: {id}"))
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/api/strategies", get(list)).route("/api/strategies/{id}", get(read).put(save).delete(remove))
}

async fn list(State(st): State<Arc<AppState>>) -> Result<Json<Vec<StrategySummary>>, ApiFailure> {
    Ok(Json(list_strategies(&st.db).await?.iter().map(Strategy::summary).collect()))
}

async fn read(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<Json<Strategy>, ApiFailure> {
    get_strategy(&st.db, &id).await?.map(Json).ok_or_else(|| not_found(&id))
}

async fn save(State(st): State<Arc<AppState>>, Path(id): Path<String>, body: Body) -> Result<Json<Strategy>, ApiFailure> {
    let input: StrategyInput = read_json(body, STRATEGY_LIMIT, "전략 본문").await?;
    check_strategy(&id, &input)?;
    let now = UnixSeconds(st.clock.now().unix());
    Ok(Json(upsert_strategy(&st.db, input, now).await?))
}

async fn remove(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<StatusCode, ApiFailure> {
    let now = UnixSeconds(st.clock.now().unix());
    delete_strategy_by_id(&st.db, &id, now).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(id: &str, source: &str, revision: i64) -> StrategyInput {
        StrategyInput { id: id.into(), name: "전략".into(), source: source.into(), last_run: None, revision: Revision(revision), origin: None }
    }

    async fn db() -> (tempfile::TempDir, AppDb) {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::test_at(&dir.path().join("vally.db")).await;
        (dir, db)
    }

    #[test]
    fn the_shape_check_refuses_a_bad_id_name_size_or_number_but_not_a_compile_error() {
        assert_eq!(check_strategy("S1", &input("S1", "import os", 1)), Ok(()));
        assert!(check_strategy("S2", &input("S1", "", 1)).is_err());
        assert!(check_strategy("a b", &input("a b", "", 1)).is_err());
        for name in ["", " 앞 공백", &"가".repeat(MAX_STRATEGY_NAME_CHARS + 1)] {
            assert!(check_strategy("S1", &StrategyInput { name: name.into(), ..input("S1", "", 1) }).is_err(), "{name:?}");
        }
        assert!(check_strategy("S1", &StrategyInput { name: "가".repeat(MAX_STRATEGY_NAME_CHARS), ..input("S1", "", 1) }).is_ok());
        assert_eq!(check_strategy("S1", &input("S1", &"x".repeat(STRATEGY_SOURCE_LIMIT + 1), 1)), Err(Refusal::TooLarge { what: "전략 코드", limit: STRATEGY_SOURCE_LIMIT }));
        let run = StrategyRun { cagr: Some(f64::INFINITY), max_drawdown: -1.0, sharpe: None, trades: 0, generation: 1, ran_at: UnixSeconds(0) };
        assert!(check_strategy("S1", &StrategyInput { last_run: Some(run), ..input("S1", "", 1) }).is_err());
    }

    fn origin(source: &str) -> StrategyOrigin {
        StrategyOrigin {
            screen_id: "SC1".into(),
            name: "신고가".into(),
            fingerprint: "0f".repeat(32),
            source: source.into(),
            left_out: vec![LeftOutCondition { condition: Some(2), reason: "순위 조건은 옮길 수 없습니다".into() }, LeftOutCondition { condition: None, reason: "상태 제외는 옮기지 않습니다".into() }],
        }
    }

    fn checked(origin: StrategyOrigin) -> Result<(), Refusal> {
        check_strategy("S1", &StrategyInput { origin: Some(origin), ..input("S1", "", 1) })
    }

    #[test]
    fn the_shape_check_bounds_every_part_of_an_origin() {
        let good = origin("buy(when=close > open)");
        assert_eq!(checked(good.clone()), Ok(()));
        let left = |count: usize, chars: usize| vec![LeftOutCondition { condition: Some(1), reason: "가".repeat(chars) }; count];
        assert_eq!(checked(StrategyOrigin { left_out: left(MAX_LEFT_OUT, MAX_LEFT_OUT_REASON_CHARS), ..good.clone() }), Ok(()));
        for broken in [
            StrategyOrigin { screen_id: String::new(), ..good.clone() },
            StrategyOrigin { screen_id: "a".repeat(MAX_SCREEN_ID_BYTES + 1), ..good.clone() },
            StrategyOrigin { name: "  ".into(), ..good.clone() },
            StrategyOrigin { name: "가".repeat(MAX_SCREEN_NAME_CHARS + 1), ..good.clone() },
            StrategyOrigin { name: format!("가{}", " ".repeat(MAX_ORIGIN_NAME_BYTES)), ..good.clone() },
            StrategyOrigin { fingerprint: String::new(), ..good.clone() },
            StrategyOrigin { fingerprint: "f".repeat(MAX_FINGERPRINT_BYTES + 1), ..good.clone() },
            StrategyOrigin { left_out: left(MAX_LEFT_OUT + 1, 1), ..good.clone() },
            StrategyOrigin { left_out: left(1, MAX_LEFT_OUT_REASON_CHARS + 1), ..good.clone() },
        ] {
            assert!(matches!(checked(broken.clone()), Err(Refusal::Invalid(_))), "{broken:?}");
        }
        assert_eq!(checked(origin(&"x".repeat(STRATEGY_SOURCE_LIMIT + 1))), Err(Refusal::TooLarge { what: "가져온 전략 코드", limit: STRATEGY_SOURCE_LIMIT }));
    }

    #[test]
    fn the_largest_strategy_with_an_origin_fits_the_body_limit_when_every_character_is_escaped() {
        let source = "\"".repeat(STRATEGY_SOURCE_LIMIT);
        let largest = StrategyOrigin {
            screen_id: "a".repeat(MAX_SCREEN_ID_BYTES),
            name: "가".repeat(MAX_SCREEN_NAME_CHARS),
            fingerprint: "f".repeat(MAX_FINGERPRINT_BYTES),
            source: source.clone(),
            left_out: vec![LeftOutCondition { condition: Some(10), reason: "\"".repeat(MAX_LEFT_OUT_REASON_CHARS) }; MAX_LEFT_OUT],
        };
        let strategy = StrategyInput { name: "가".repeat(MAX_STRATEGY_NAME_CHARS), origin: Some(largest), ..input("S1", &source, 1) };
        assert_eq!(check_strategy("S1", &strategy), Ok(()));
        assert!(serde_json::to_vec(&strategy).unwrap().len() <= STRATEGY_LIMIT);
    }

    #[tokio::test]
    async fn an_origin_survives_saving_and_a_save_without_one_clears_it() {
        let (_dir, db) = db().await;
        let with_origin = StrategyInput { origin: Some(origin("buy(when=close > open)")), ..input("A", "buy(when=close > 1)", 10) };
        upsert_strategy(&db, with_origin.clone(), UnixSeconds(100)).await.unwrap();
        assert_eq!(get_strategy(&db, "A").await.unwrap().unwrap().input(), with_origin);
        let same_revision = StrategyInput { origin: None, ..with_origin.clone() };
        assert!(matches!(upsert_strategy(&db, same_revision, UnixSeconds(200)).await, Err(StoreError::Stale(Revision(10)))));
        assert_eq!(get_strategy(&db, "A").await.unwrap().unwrap().origin, with_origin.origin);
        upsert_strategy(&db, input("A", "buy(when=close > 2)", 11), UnixSeconds(300)).await.unwrap();
        assert_eq!(get_strategy(&db, "A").await.unwrap().unwrap().origin, None);
    }

    #[test]
    fn a_document_without_an_origin_reads_and_writes_without_the_key() {
        let old = serde_json::json!({"id": "S1", "name": "전략", "source": "", "lastRun": null, "revision": 1});
        let read: StrategyInput = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(read.origin, None);
        assert_eq!(serde_json::to_value(&read).unwrap(), old);
        let null = serde_json::from_value::<StrategyInput>(serde_json::json!({"id": "S1", "name": "전략", "source": "", "lastRun": null, "revision": 1, "origin": null})).unwrap();
        assert_eq!(null.origin, None);
        let broken = serde_json::json!({"id": "S1", "name": "전략", "source": "", "lastRun": null, "revision": 1, "origin": {"screenId": "SC1"}});
        assert!(serde_json::from_value::<StrategyInput>(broken).is_err());
    }

    #[tokio::test]
    async fn a_database_from_before_origins_keeps_its_strategies_and_refuses_a_broken_origin() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vally.db");
        {
            let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path).create_if_missing(true);
            let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect_with(options).await.unwrap();
            sqlx::migrate!("./migrations").run_to(58, &pool).await.unwrap();
            sqlx::query("INSERT INTO strategies (id, name, source, last_run, updated_at, revision) VALUES ('OLD', '옛 전략', 'buy(when=close > open)', NULL, 100, 7)").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let old = get_strategy(&db, "OLD").await.unwrap().unwrap();
        assert_eq!((old.source.as_str(), old.revision, old.origin), ("buy(when=close > open)", Revision(7), None));
        let mut tx = db.begin_write().await.unwrap();
        assert!(sqlx::query("UPDATE strategies SET origin = '{' WHERE id = 'OLD'").execute(&mut *tx).await.is_err(), "JSON이 아닌 출처는 저장소가 거절한다");
        sqlx::query("UPDATE strategies SET origin = '{}' WHERE id = 'OLD'").execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
        assert!(matches!(get_strategy(&db, "OLD").await, Err(StoreError::Db(_))), "필드가 빠진 출처는 읽지 않는다");
    }

    #[tokio::test]
    async fn a_saved_strategy_lists_newest_first_refuses_an_older_revision_and_stays_deleted() {
        let (_dir, db) = db().await;
        upsert_strategy(&db, input("A", "buy(when=close > open)", 10), UnixSeconds(100)).await.unwrap();
        upsert_strategy(&db, input("B", "buy(when=smaa(close, 3) > close)", 11), UnixSeconds(200)).await.unwrap();
        let listed: Vec<StrategySummary> = list_strategies(&db).await.unwrap().iter().map(Strategy::summary).collect();
        assert_eq!(listed.iter().map(|s| (s.id.as_str(), s.compiles)).collect::<Vec<_>>(), [("B", false), ("A", true)]);
        assert!(matches!(upsert_strategy(&db, input("A", "", 10), UnixSeconds(300)).await, Err(StoreError::Stale(Revision(10)))));
        delete_strategy_by_id(&db, "A", UnixSeconds(400)).await.unwrap();
        assert_eq!(get_strategy(&db, "A").await.unwrap(), None);
        assert!(upsert_strategy(&db, input("A", "", 11), UnixSeconds(500)).await.is_ok());
    }
}
