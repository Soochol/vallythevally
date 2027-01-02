use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, StockCode, Symbol};
use serde_json::{Map, Value};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};

use crate::api::{ApiErrorCode, KstDate as WireDate, StockBusiness, StockBusinessBasis, StockFact, StockFactWeight, StockStoryAnswer, StockStoryEdition};
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};

const SCHEMA_VERSION: i64 = 1;
const FACTS_SCHEMA_VERSION: i64 = 1;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/symbols/{code}/story", get(stock_story::<H>))
}

async fn stock_story<H: CollectedHost>(State(st): State<Arc<H>>, AxumPath(code): AxumPath<String>, Query(query): Query<HashMap<String, String>>) -> Result<Json<StockStoryAnswer>, H::Failure> {
    st.answer(async {
        let stock = requested_stock(&code)?;
        let wanted = query.get("date").map(|date| date.parse::<WireDate>()).transpose().map_err(ApiFailure::bad_request)?;
        let Some(shared_dir) = st.collector_paths().shared_dir().map(Path::to_path_buf) else {
            return Ok(no_story());
        };
        let today = st.clock().now().kst_date();
        let mut answer = story_by_day(&shared_dir, &stock, wanted.map(|date| date.0), today).await.map_err(|detail| unreadable(&code, detail))?;
        answer.facts = facts_of(&shared_dir, &stock).await.unwrap_or_else(|detail| {
            tracing::error!(code, reason = %detail, "공시 한 줄을 읽지 못했습니다");
            Vec::new()
        });
        answer.business = business_of(&shared_dir, &stock).await.unwrap_or_else(|detail| {
            tracing::error!(code, reason = %detail, "사업 내용을 읽지 못했습니다");
            None
        });
        Ok(answer)
    })
    .await
    .map(Json)
}

fn database_path(shared_dir: &Path) -> PathBuf {
    shared_dir.join("stock-stories").join("stories.db")
}

fn no_story() -> StockStoryAnswer {
    StockStoryAnswer { business: None, story: None, editions: Vec::new(), facts: Vec::new() }
}

async fn opened(path: &Path, expected: i64) -> Result<SqliteConnection, String> {
    let options = SqliteConnectOptions::new().filename(path).read_only(true).create_if_missing(false).busy_timeout(BUSY_TIMEOUT);
    let mut database = SqliteConnection::connect_with(&options).await.map_err(|error| error.to_string())?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version").fetch_one(&mut database).await.map_err(|error| error.to_string())?;
    if version != expected {
        return Err(format!("스키마 버전이 {version}입니다. {expected}이어야 합니다"));
    }
    Ok(database)
}

async fn facts_of(shared_dir: &Path, stock: &StockCode) -> Result<Vec<StockFact>, String> {
    let path = shared_dir.join("stock-stories").join("facts.db");
    if !tokio::fs::try_exists(&path).await.map_err(|error| error.to_string())? {
        return Ok(Vec::new());
    }
    let mut database = opened(&path, FACTS_SCHEMA_VERSION).await?;
    let rows: Vec<(String, String, String, String)> = sqlx::query_as("SELECT receipt_no, date, line, weight FROM facts WHERE code = ? AND line IS NOT NULL ORDER BY date, receipt_no")
        .bind(stock.as_str())
        .fetch_all(&mut database)
        .await
        .map_err(|error| error.to_string())?;
    rows.into_iter()
        .map(|(receipt_no, date, line, weight)| {
            let weight = match weight.as_str() {
                "rewrite" => StockFactWeight::Rewrite,
                "listed" => StockFactWeight::Listed,
                "routine" => StockFactWeight::Routine,
                other => return Err(format!("모르는 중요도 {other}입니다")),
            };
            let date = KstDate::parse_yyyymmdd(&date).map(WireDate).ok_or_else(|| format!("{date}는 날짜가 아닙니다"))?;
            Ok(StockFact { receipt_no, date, line, weight })
        })
        .collect()
}

type BusinessRow = (String, String, i32, u8, Option<String>, String, bool);

async fn business_of(shared_dir: &Path, stock: &StockCode) -> Result<Option<StockBusiness>, String> {
    let path = shared_dir.join("stock-stories").join("facts.db");
    if !tokio::fs::try_exists(&path).await.map_err(|error| error.to_string())? {
        return Ok(None);
    }
    let mut database = opened(&path, FACTS_SCHEMA_VERSION).await?;
    let has_businesses: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'businesses')").fetch_one(&mut database).await.map_err(|error| error.to_string())?;
    if !has_businesses {
        return Ok(None);
    }
    let row: Option<BusinessRow> = sqlx::query_as("SELECT line, receipt_no, year, quarter, basis, parts, overlaps FROM businesses WHERE code = ? AND line IS NOT NULL")
        .bind(stock.as_str())
        .fetch_optional(&mut database)
        .await
        .map_err(|error| error.to_string())?;
    row.map(|(line, receipt_no, year, quarter, basis, parts, overlaps)| {
        let basis = basis.map(|name| match name.as_str() {
            "segment" => Ok(StockBusinessBasis::Segment),
            "product" => Ok(StockBusinessBasis::Product),
            "region" => Ok(StockBusinessBasis::Region),
            other => Err(format!("모르는 매출 기준 {other}입니다")),
        }).transpose()?;
        let parts = serde_json::from_str(&parts).map_err(|error| error.to_string())?;
        Ok(StockBusiness { line, receipt_no, year, quarter, basis, parts, overlaps })
    }).transpose()
}

pub struct StoryCalls {
    pub date: String,
    pub task: String,
    pub model: String,
    pub calls: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub usd: f64,
}

pub async fn story_calls_since(shared_dir: &Path, first: KstDate) -> Result<Vec<StoryCalls>, String> {
    let path = shared_dir.join("stock-stories").join("facts.db");
    if !tokio::fs::try_exists(&path).await.map_err(|error| error.to_string())? {
        return Ok(Vec::new());
    }
    let mut database = opened(&path, FACTS_SCHEMA_VERSION).await?;
    let rows: Vec<(String, String, String, i64, i64, i64, f64)> = sqlx::query_as(
        "SELECT date(at, 'unixepoch', '+9 hours') AS day, task, model, COUNT(*), SUM(input), SUM(output), CAST(SUM(usd) AS REAL) FROM calls WHERE day >= ? GROUP BY day, task, model ORDER BY day DESC, MIN(at)",
    )
    .bind(first.to_string())
    .fetch_all(&mut database)
    .await
    .map_err(|error| error.to_string())?;
    Ok(rows.into_iter().map(|(date, task, model, calls, input_tokens, output_tokens, usd)| StoryCalls { date, task, model, calls, input_tokens, output_tokens, usd }).collect())
}

async fn story_by_day(shared_dir: &Path, stock: &StockCode, wanted: Option<KstDate>, today: KstDate) -> Result<StockStoryAnswer, String> {
    let path = database_path(shared_dir);
    if !tokio::fs::try_exists(&path).await.map_err(|error| error.to_string())? {
        return Ok(no_story());
    }
    let mut database = opened(&path, SCHEMA_VERSION).await?;
    let editions: Vec<(String, String)> = sqlx::query_as("SELECT date, title FROM stories WHERE code = ? AND date <= ? ORDER BY date DESC")
        .bind(stock.as_str())
        .bind(today.to_string())
        .fetch_all(&mut database)
        .await
        .map_err(|error| error.to_string())?;
    let row: Option<(String, String, String, String)> = sqlx::query_as("SELECT date, type, title, body FROM stories WHERE code = ? AND date <= ? ORDER BY date DESC LIMIT 1")
        .bind(stock.as_str())
        .bind(wanted.map_or(today, |day| day.min(today)).to_string())
        .fetch_optional(&mut database)
        .await
        .map_err(|error| error.to_string())?;
    let editions = editions.into_iter().map(|(date, title)| Ok(StockStoryEdition { date: date.parse()?, title })).collect::<Result<_, String>>()?;
    let story = row.map(|(date, story_type, title, body)| {
        let mut story: Map<String, Value> = serde_json::from_str(&body)?;
        for (name, value) in [("code", stock.as_str().to_owned()), ("date", date), ("type", story_type), ("title", title)] {
            story.insert(name.to_owned(), Value::String(value));
        }
        serde_json::from_value(Value::Object(story))
    })
    .transpose()
    .map_err(|error: serde_json::Error| error.to_string())?;
    Ok(StockStoryAnswer { business: None, story, editions, facts: Vec::new() })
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

    use super::story_writer::{publish_stories, put_facts};
    use super::*;

    fn written(date: &str, title: &str) -> Value {
        json!({
            "code": "005930", "name": "가나전자", "date": date, "type": "숫자가 받쳐 주는 상승", "model": "시험", "title": title, "lead": "설명",
            "up": [], "down": [], "events": [], "watch": [], "breaks": ["이익이 줄 때"], "sources": [],
        })
    }

    #[tokio::test]
    async fn a_filing_line_written_by_the_skill_is_read_for_its_stock_and_a_held_one_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let stock = StockCode::parse("005930").unwrap();
        assert_eq!(facts_of(dir.path(), &stock).await, Ok(Vec::new()));
        let fact = |receipt: &str, code: &str, line: Option<&str>| json!({ "receiptNo": receipt, "code": code, "date": "20261209", "line": line, "evidence": line, "weight": line.map(|_| "rewrite"), "problem": null });
        let batch = json!([{ "call": { "task": "공시 읽기", "model": "시험", "input": 1, "output": 1, "usd": 0.1 }, "facts": [fact("1", "005930", Some("1,200억원 공급계약")), fact("2", "005930", None), fact("3", "000660", Some("다른 회사"))] }]);
        put_facts(dir.path(), &batch);
        put_facts(dir.path(), &batch);
        assert_eq!(facts_of(dir.path(), &stock).await, Ok(vec![StockFact { receipt_no: "1".into(), date: "2026-12-09".parse().unwrap(), line: "1,200억원 공급계약".into(), weight: StockFactWeight::Rewrite }]));
        let used = story_calls_since(dir.path(), KstDate::parse_yyyymmdd("20261201").unwrap()).await.unwrap();
        assert_eq!(used.iter().map(|day| (day.task.as_str(), day.model.as_str(), day.calls, day.input_tokens, day.output_tokens, day.usd)).collect::<Vec<_>>(), [("공시 읽기", "시험", 2, 2, 2, 0.2)]);
        assert!(story_calls_since(dir.path(), KstDate::parse_yyyymmdd("20990101").unwrap()).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn what_the_company_sells_is_read_as_the_skill_wrote_it_and_a_held_line_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let stock = |code: &str| StockCode::parse(code).unwrap();
        let call = json!({ "task": "사업 내용 읽기", "model": "시험", "input": 1, "output": 1, "usd": 0.1 });
        put_facts(dir.path(), &json!([]));
        assert_eq!(business_of(dir.path(), &stock("005930")).await, Ok(None));
        let told = |code: &str, line: Option<&str>| json!({ "call": call, "business": { "code": code, "receiptNo": "7", "year": 2025, "quarter": 4, "line": line, "basis": "segment", "overlaps": true, "problem": null,
            "parts": [{ "name": "가전", "about": "냉장고", "share": 0.6, "amount": 6e11, "before": null }, { "name": "부품", "about": "", "share": 0.4, "amount": 4e11, "before": 3e11 }] } });
        put_facts(dir.path(), &json!([told("005930", Some("가전을 만들어 파는 회사입니다")), told("000660", None)]));
        let found = business_of(dir.path(), &stock("005930")).await.unwrap().unwrap();
        assert_eq!((found.line.as_str(), found.year, found.quarter, found.basis, found.overlaps), ("가전을 만들어 파는 회사입니다", 2025, 4, Some(StockBusinessBasis::Segment), true));
        assert_eq!(found.parts.iter().map(|part| (part.name.as_str(), part.share, part.before)).collect::<Vec<_>>(), [("가전", 0.6, None), ("부품", 0.4, Some(3e11))]);
        assert_eq!(business_of(dir.path(), &stock("000660")).await, Ok(None));
    }

    async fn title_on(shared_dir: &Path, today: &str) -> Result<Option<String>, String> {
        let stock = StockCode::parse("005930").unwrap();
        story_by_day(shared_dir, &stock, None, KstDate::parse_yyyymmdd(today).unwrap()).await.map(|answer| answer.story.map(|story| story.title))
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
    async fn a_story_told_in_scenes_is_read_as_the_skill_wrote_it() {
        let dir = tempfile::tempdir().unwrap();
        let scene = json!({ "from": "2026-01-02", "name": "이익 확인", "title": "이익이 늘었습니다", "happened": "실적을 냈습니다.", "thought": "많이 벌었다", "sources": ["F1"] });
        let question = json!({ "title": "4분기 이익", "when": "날짜 미정", "known": "3분기는 늘었습니다.", "unknown": "4분기는 모릅니다.", "sources": [] });
        publish_stories(dir.path(), &[json!({
            "code": "005930", "name": "가나전자", "date": "2026-12-30", "type": "숫자가 받쳐 주는 상승", "model": "시험", "title": "오늘", "lead": "설명", "why": "이익이 늘었습니다.",
            "yearScenes": [scene], "fiveYearScenes": [], "questions": [question], "sources": [],
        })]);
        let today = KstDate::parse_yyyymmdd("20261230").unwrap();
        let story = story_by_day(dir.path(), &StockCode::parse("005930").unwrap(), None, today).await.unwrap().story.unwrap();
        assert_eq!((story.why.as_deref(), story.year_scenes[0].name.as_str(), story.questions[0].title.as_str()), (Some("이익이 늘었습니다."), "이익 확인", "4분기 이익"));
        assert!(story.five_year_scenes.is_empty() && story.up.is_empty());
    }

    #[tokio::test]
    async fn an_earlier_story_is_read_with_every_date_written_up_to_today() {
        let dir = tempfile::tempdir().unwrap();
        publish_stories(dir.path(), &[written("2026-12-18", "첫 글"), written("2026-12-25", "둘째 글"), written("2027-01-01", "셋째 글"), written("2027-01-08", "내일 글")]);
        let stock = StockCode::parse("005930").unwrap();
        let day = |text| KstDate::parse_yyyymmdd(text).unwrap();
        let read = async |wanted| {
            let answer = story_by_day(dir.path(), &stock, Some(day(wanted)), day("20270107")).await.unwrap();
            let dates: Vec<String> = answer.editions.iter().map(|edition| edition.date.0.to_string()).collect();
            assert_eq!(dates, ["2027-01-01", "2026-12-25", "2026-12-18"]);
            assert_eq!(answer.editions[1].title, "둘째 글");
            answer.story.map(|story| story.title)
        };
        assert_eq!(read("20261225").await.as_deref(), Some("둘째 글"));
        assert_eq!(read("20261228").await.as_deref(), Some("둘째 글"));
        assert_eq!(read("20270108").await.as_deref(), Some("셋째 글"));
        assert_eq!(read("20261217").await, None);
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
