use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{Path as AxumPath, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, StockCode, Symbol};
use serde_json::{Map, Value};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};

use crate::api::{ApiErrorCode, StockStory, StockStoryAnswer};
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};

const SCHEMA_VERSION: i64 = 1;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/symbols/{code}/story", get(stock_story::<H>))
}

async fn stock_story<H: CollectedHost>(State(st): State<Arc<H>>, AxumPath(code): AxumPath<String>) -> Result<Json<StockStoryAnswer>, H::Failure> {
    st.answer(async {
        let stock = requested_stock(&code)?;
        let Some(shared_dir) = st.collector_paths().shared_dir().map(Path::to_path_buf) else {
            return Ok(StockStoryAnswer { story: None });
        };
        let today = st.clock().now().kst_date();
        let story = latest_story(&shared_dir, &stock, today).await.map_err(|detail| unreadable(&code, detail))?;
        Ok(StockStoryAnswer { story })
    })
    .await
    .map(Json)
}

fn database_path(shared_dir: &Path) -> PathBuf {
    shared_dir.join("stock-stories").join("stories.db")
}

async fn latest_story(shared_dir: &Path, stock: &StockCode, today: KstDate) -> Result<Option<StockStory>, String> {
    let path = database_path(shared_dir);
    if !tokio::fs::try_exists(&path).await.map_err(|error| error.to_string())? {
        return Ok(None);
    }
    let options = SqliteConnectOptions::new().filename(&path).read_only(true).create_if_missing(false).busy_timeout(BUSY_TIMEOUT);
    let mut database = SqliteConnection::connect_with(&options).await.map_err(|error| error.to_string())?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version").fetch_one(&mut database).await.map_err(|error| error.to_string())?;
    if version != SCHEMA_VERSION {
        return Err(format!("스키마 버전이 {version}입니다. {SCHEMA_VERSION}이어야 합니다"));
    }
    let row: Option<(String, String, String, String)> = sqlx::query_as("SELECT date, type, title, body FROM stories WHERE code = ? AND date <= ? ORDER BY date DESC LIMIT 1")
        .bind(stock.as_str())
        .bind(today.to_string())
        .fetch_optional(&mut database)
        .await
        .map_err(|error| error.to_string())?;
    row.map(|(date, story_type, title, body)| {
        let mut story: Map<String, Value> = serde_json::from_str(&body)?;
        for (name, value) in [("code", stock.as_str().to_owned()), ("date", date), ("type", story_type), ("title", title)] {
            story.insert(name.to_owned(), Value::String(value));
        }
        serde_json::from_value(Value::Object(story))
    })
    .transpose()
    .map_err(|error: serde_json::Error| error.to_string())
}

fn requested_stock(code: &str) -> Result<StockCode, ApiFailure> {
    match Symbol::parse(code).map_err(|error| ApiFailure::bad_request(error.to_string()))? {
        Symbol::Stock(stock) => Ok(stock),
        Symbol::Index(_) => Err(ApiFailure::bad_request("지수에는 종목 이야기가 없습니다")),
    }
}

fn unreadable(code: &str, detail: String) -> ApiFailure {
    tracing::error!(code, reason = %detail, "종목 이야기를 읽지 못했습니다");
    ApiFailure::new(ApiErrorCode::Internal, "종목 이야기를 읽지 못했습니다")
}

#[cfg(test)]
#[path = "../tests/support/story_writer.rs"]
mod story_writer;

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use serde_json::json;

    use super::story_writer::publish_stories;
    use super::*;

    fn written(date: &str, title: &str) -> Value {
        json!({
            "code": "005930", "name": "가나전자", "date": date, "type": "숫자가 받쳐 주는 상승", "model": "시험", "title": title, "lead": "설명",
            "up": [], "down": [], "events": [], "watch": [], "breaks": ["이익이 줄 때"], "sources": [],
        })
    }

    async fn title_on(shared_dir: &Path, today: &str) -> Result<Option<String>, String> {
        let stock = StockCode::parse("005930").unwrap();
        latest_story(shared_dir, &stock, KstDate::parse_yyyymmdd(today).unwrap()).await.map(|story| story.map(|story| story.title))
    }

    async fn change(shared_dir: &Path, statement: &'static str) {
        let options = SqliteConnectOptions::new().filename(database_path(shared_dir));
        let mut database = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::query(statement).execute(&mut database).await.unwrap();
        database.close().await.unwrap();
    }

    #[tokio::test]
    async fn the_latest_story_up_to_today_is_read_from_what_the_skill_wrote() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(title_on(dir.path(), "20261230").await, Ok(None));
        publish_stories(dir.path(), &[written("2026-12-30", "오늘"), written("2026-12-31", "내일")]);
        publish_stories(dir.path(), &[written("2026-12-28", "지난 글")]);
        assert_eq!(title_on(dir.path(), "20261227").await, Ok(None));
        assert_eq!(title_on(dir.path(), "20261229").await, Ok(Some("지난 글".to_owned())));
        assert_eq!(title_on(dir.path(), "20261230").await, Ok(Some("오늘".to_owned())));

        let folder = dir.path().join("stock-stories");
        let set_mode = |path: &Path, mode| std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        set_mode(&database_path(dir.path()), 0o444);
        set_mode(&folder, 0o555);
        let read_only = title_on(dir.path(), "20261230").await;
        set_mode(&folder, 0o755);
        assert_eq!(read_only, Ok(Some("오늘".to_owned())));
    }

    #[tokio::test]
    async fn a_broken_story_another_schema_and_a_broken_file_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        publish_stories(dir.path(), &[written("2026-12-30", "오늘")]);
        change(dir.path(), "UPDATE stories SET body = '{}'").await;
        assert!(title_on(dir.path(), "20261230").await.is_err());

        publish_stories(dir.path(), &[written("2026-12-30", "오늘")]);
        assert!(title_on(dir.path(), "20261230").await.is_ok());
        change(dir.path(), "PRAGMA user_version = 2").await;
        assert!(title_on(dir.path(), "20261230").await.is_err());

        std::fs::write(database_path(dir.path()), "x".repeat(4096)).unwrap();
        assert!(title_on(dir.path(), "20261230").await.is_err());
    }
}
