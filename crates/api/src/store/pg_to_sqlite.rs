use super::gateway_drain::event_type_name;
use super::sqlite_check::{CheckError, Verified, verify_in};
use super::sqlite_new_file::{NewDatabase, Reservation};
use contract::accumulate::{AccumulatePlan, AccumulateRunReply};
use contract::audit::AuditEntry;
use contract::vault_blob::VaultBlob;
use futures_util::TryStreamExt;
use sqlx::postgres::{PgConnection, PgRow};
use sqlx::sqlite::{SqliteConnectOptions, SqliteRow};
use sqlx::{Connection, Row, SqliteConnection};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy)]
enum Kind {
    Bytes,
    Int,
    Flag,
    Text,
    Day,
    VaultBlobJson,
    RunReplyJson,
    PlanJson,
}

struct Table {
    name: &'static str,
    columns: &'static [(&'static str, Kind)],
}

const DROPPED_TABLES: [&str; 2] = ["_sqlx_migrations", "pending_logins"];

const TABLES: [Table; 21] = {
    use Kind::{Bytes, Day, Flag, Int, PlanJson, RunReplyJson, Text, VaultBlobJson};
    [
        Table { name: "accounts", columns: &[("id", Bytes), ("provider", Text), ("created_at", Int), ("document_seq", Int), ("document_bytes", Int), ("document_count", Int), ("audit_seq", Int), ("audit_head", Bytes), ("ai_quota_key", Bytes), ("purged_through_seq", Int), ("nickname", Text), ("email", Text), ("order_version", Int), ("terms_version", Text), ("terms_accepted_at", Int)] },
        Table { name: "identities", columns: &[("provider", Text), ("subject", Text), ("account_id", Bytes)] },
        Table { name: "sessions", columns: &[("token_hash", Bytes), ("account_id", Bytes), ("created_at", Int), ("last_used_at", Int), ("device_key", Bytes), ("last_ticket_signed_at_ms", Int), ("last_refusal_audit_ms", Int), ("last_vault_signed_at_ms", Int)] },
        Table { name: "account_cells", columns: &[("account_id", Bytes), ("cell", Int)] },
        Table { name: "documents", columns: &[("account_id", Bytes), ("kind", Text), ("id", Text), ("version", Int), ("deleted", Flag), ("body", Text), ("size", Int), ("seq", Int), ("updated_at_ms", Int)] },
        Table { name: "audit_log", columns: &[("account_id", Bytes), ("seq", Int), ("prev_hash", Bytes), ("hash", Bytes), ("entry", Text)] },
        Table { name: "device_keys", columns: &[("account_id", Bytes), ("fingerprint", Bytes), ("public_key", Bytes), ("registered_at_ms", Int)] },
        Table { name: "accumulate_leases", columns: &[("account_id", Bytes), ("device_key", Bytes), ("envelope", Text), ("expires_at_ms", Int), ("granted_at_ms", Int)] },
        Table { name: "accumulate_runs", columns: &[("account_id", Bytes), ("rule_id", Text), ("run_date", Text), ("at_ms", Int), ("reply", RunReplyJson)] },
        Table { name: "accumulate_claims", columns: &[("account_id", Bytes), ("rule_id", Text), ("run_date", Text), ("plan", PlanJson), ("origin", Text), ("claimed_at_ms", Int), ("claimant", Bytes)] },
        Table { name: "vault_blobs", columns: &[("account_id", Bytes), ("version", Int), ("blob", VaultBlobJson), ("updated_at_ms", Int)] },
        Table { name: "heatmap_catalog", columns: &[("singleton", Flag), ("version", Int), ("body", Text), ("size", Int), ("updated_at_ms", Int), ("updated_by", Bytes)] },
        Table { name: "heatmap_catalog_versions", columns: &[("version", Int), ("body", Text), ("published_at_ms", Int), ("published_by", Bytes), ("via", Text), ("note", Text), ("added", Int), ("removed", Int), ("changed", Int)] },
        Table { name: "ai_usage_days", columns: &[("quota_key", Bytes), ("day", Day), ("calls", Int), ("input_tokens", Int), ("cache_read_tokens", Int), ("cache_write_tokens", Int), ("output_tokens", Int), ("cost_micros", Int), ("held_calls", Int), ("held_tokens", Int), ("held_micros", Int), ("last_reserved_at_ms", Int)] },
        Table { name: "ai_budget_days", columns: &[("day", Day), ("calls", Int), ("input_tokens", Int), ("output_tokens", Int), ("cost_micros", Int), ("held_micros", Int), ("alerted_at_ms", Int)] },
        Table { name: "ai_reservations", columns: &[("id", Int), ("quota_key", Bytes), ("day", Day), ("held_tokens", Int), ("held_micros", Int), ("created_at_ms", Int), ("expires_at_ms", Int)] },
        Table { name: "ai_limits", columns: &[("quota_key", Bytes), ("tier", Text), ("day_calls", Int), ("month_calls", Int), ("day_tokens", Int), ("month_tokens", Int), ("updated_at_ms", Int)] },
        Table { name: "ai_events", columns: &[("id", Int), ("at_ms", Int), ("day", Day), ("quota_key", Bytes), ("model", Text), ("attempt", Int), ("outcome", Text), ("upstream_status", Int), ("input_tokens", Int), ("cache_read_tokens", Int), ("cache_write_tokens", Int), ("output_tokens", Int), ("cost_micros", Int), ("latency_ms", Int)] },
        Table { name: "key_owners", columns: &[("broker", Int), ("key_fingerprint", Text), ("account_id", Bytes), ("place", Text), ("holder", Text), ("device_fingerprint", Text), ("claimed_at_ms", Int), ("beat_at_ms", Int)] },
        Table { name: "order_intents", columns: &[("account_id", Bytes), ("idempotency_key", Text), ("broker", Int), ("broker_account", Text), ("command", Text), ("origin", Text), ("at_ms", Int), ("result", Text), ("settled_at_ms", Int), ("lapsed", Flag), ("send_started_at_ms", Int), ("unknown_reported", Flag), ("diagnostics", Text)] },
        Table { name: "service_settings", columns: &[("singleton", Flag), ("signup", Text), ("max_accounts", Int), ("updated_at", Int)] },
    ]
};

const COUNTERS: &str = "SELECT id, document_seq, document_bytes, document_count, audit_seq, audit_head, order_version FROM accounts";
const OPEN_ORDERS: &str = "SELECT account_id, idempotency_key, command FROM order_intents WHERE result IS NULL";
const DOCUMENT_BODIES: &str = "SELECT account_id, kind, id, body FROM documents";

#[derive(Debug)]
pub enum MigrateError {
    Taken(PathBuf),
    SourceSchema(String),
    Value { table: &'static str, reason: String },
    Mismatch(String),
    Check(CheckError),
    Database(sqlx::Error),
    Schema(sqlx::migrate::MigrateError),
    Io(std::io::Error),
}

impl fmt::Display for MigrateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            MigrateError::Taken(path) => write!(f, "이미 있는 파일은 덮어쓰지 않습니다: {}", path.display()),
            MigrateError::SourceSchema(reason) => write!(f, "Postgres 스키마가 이 도구가 아는 것과 다릅니다: {reason}"),
            MigrateError::Value { table, reason } => write!(f, "{table} 값을 옮기지 못했습니다: {reason}"),
            MigrateError::Mismatch(what) => write!(f, "옮긴 자료가 원본과 다릅니다: {what}"),
            MigrateError::Check(error) => write!(f, "옮긴 파일 검증 실패: {error}"),
            MigrateError::Database(error) => write!(f, "저장소를 다루지 못했습니다: {error}"),
            MigrateError::Schema(error) => write!(f, "SQLite 스키마를 만들지 못했습니다: {error}"),
            MigrateError::Io(error) => write!(f, "파일을 다루지 못했습니다: {error}"),
        }
    }
}

impl std::error::Error for MigrateError {}

impl From<sqlx::Error> for MigrateError {
    fn from(error: sqlx::Error) -> MigrateError {
        MigrateError::Database(error)
    }
}

impl From<CheckError> for MigrateError {
    fn from(error: CheckError) -> MigrateError {
        MigrateError::Check(error)
    }
}

impl From<std::io::Error> for MigrateError {
    fn from(error: std::io::Error) -> MigrateError {
        MigrateError::Io(error)
    }
}

#[derive(Debug)]
pub struct Migrated {
    pub rows: Vec<(&'static str, u64)>,
    pub verified: Verified,
}

async fn require_known_schema(source: &mut PgConnection) -> Result<(), MigrateError> {
    let applied: Vec<i64> = sqlx::query_scalar("SELECT version FROM _sqlx_migrations WHERE success ORDER BY version").fetch_all(&mut *source).await?;
    let bundled: Vec<i64> = sqlx::migrate!("./migrations").iter().map(|migration| migration.version).collect();
    if applied != bundled {
        return Err(MigrateError::SourceSchema(format!("적용된 마이그레이션 {}개, 필요한 것 {}개. 같은 버전의 api를 Postgres로 한 번 띄운 뒤 다시 하세요", applied.len(), bundled.len())));
    }
    let columns: Vec<(String, String)> = sqlx::query_as("SELECT table_name::text, column_name::text FROM information_schema.columns WHERE table_schema = current_schema() AND is_generated <> 'ALWAYS'").fetch_all(&mut *source).await?;
    let mut found: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (table, column) in columns {
        if !DROPPED_TABLES.contains(&table.as_str()) {
            found.entry(table).or_default().insert(column);
        }
    }
    let known: BTreeMap<String, BTreeSet<String>> = TABLES.iter().map(|table| (table.name.to_owned(), table.columns.iter().map(|(column, _)| (*column).to_owned()).collect())).collect();
    if let Some(table) = found.keys().chain(known.keys()).find(|table| found.get(*table) != known.get(*table)) {
        return Err(MigrateError::SourceSchema(format!("{table} 표의 열이 다릅니다")));
    }
    Ok(())
}

fn selected(column: &str, kind: Kind) -> String {
    match kind {
        Kind::Bytes | Kind::Flag | Kind::Text => column.to_owned(),
        Kind::Int => format!("{column}::int8 AS {column}"),
        Kind::Day => format!("({column} - DATE '1970-01-01')::int8 AS {column}"),
        Kind::VaultBlobJson | Kind::RunReplyJson | Kind::PlanJson => format!("{column}::text AS {column}"),
    }
}

fn reserialized<T: serde::de::DeserializeOwned + serde::Serialize>(table: &'static str, text: Option<String>) -> Result<Option<String>, MigrateError> {
    let invalid = |error: serde_json::Error| MigrateError::Value { table, reason: error.to_string() };
    text.map(|text| serde_json::from_str::<T>(&text).and_then(|value| serde_json::to_string(&value)).map_err(invalid)).transpose()
}

async fn copy_table(source: &mut PgConnection, target: &mut SqliteConnection, table: &Table) -> Result<u64, MigrateError> {
    let select = format!("SELECT {} FROM {}", table.columns.iter().map(|(column, kind)| selected(column, *kind)).collect::<Vec<_>>().join(", "), table.name);
    let derived: &[&str] = if table.name == "audit_log" { &["at_ms", "event_type"] } else { &[] };
    let names: Vec<&str> = table.columns.iter().map(|(column, _)| *column).chain(derived.iter().copied()).collect();
    let places: Vec<String> = (1..=names.len()).map(|place| format!("${place}")).collect();
    let insert = format!("INSERT INTO {} ({}) VALUES ({})", table.name, names.join(", "), places.join(", "));
    let mut rows = sqlx::query(sqlx::AssertSqlSafe(select)).fetch(source);
    let mut copied = 0;
    while let Some(row) = rows.try_next().await? {
        let mut statement = sqlx::query(sqlx::AssertSqlSafe(insert.clone()));
        for (column, kind) in table.columns {
            statement = match kind {
                Kind::Bytes => statement.bind(row.try_get::<Option<Vec<u8>>, _>(*column)?),
                Kind::Int | Kind::Day => statement.bind(row.try_get::<Option<i64>, _>(*column)?),
                Kind::Flag => statement.bind(row.try_get::<Option<bool>, _>(*column)?),
                Kind::Text => statement.bind(row.try_get::<Option<String>, _>(*column)?),
                Kind::VaultBlobJson => statement.bind(reserialized::<VaultBlob>(table.name, row.try_get(*column)?)?),
                Kind::RunReplyJson => statement.bind(reserialized::<AccumulateRunReply>(table.name, row.try_get(*column)?)?),
                Kind::PlanJson => statement.bind(reserialized::<AccumulatePlan>(table.name, row.try_get(*column)?)?),
            };
        }
        if !derived.is_empty() {
            let (at_ms, event_type) = audit_columns(&row)?;
            statement = statement.bind(at_ms).bind(event_type);
        }
        statement.execute(&mut *target).await?;
        copied += 1;
    }
    Ok(copied)
}

fn audit_columns(row: &PgRow) -> Result<(i64, String), MigrateError> {
    let invalid = |reason: String| MigrateError::Value { table: "audit_log", reason };
    let entry: AuditEntry = serde_json::from_str(row.try_get("entry")?).map_err(|error| invalid(error.to_string()))?;
    let event_type = event_type_name(&entry.event).ok_or_else(|| invalid("사건 종류를 읽지 못했습니다".to_owned()))?;
    Ok((entry.at_ms, event_type))
}

type Counter = (Vec<u8>, [i64; 5], Vec<u8>);

fn mismatch(what: impl Into<String>) -> MigrateError {
    MigrateError::Mismatch(what.into())
}

async fn compare_in(source: &mut PgConnection, copy: &mut SqliteConnection) -> Result<Verified, MigrateError> {
    for table in &TABLES {
        let count = format!("SELECT COUNT(*) FROM {}", table.name);
        let expected: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(count.clone())).fetch_one(&mut *source).await?;
        let found: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(count)).fetch_one(&mut *copy).await?;
        if expected != found {
            return Err(mismatch(format!("{} 줄 수 {expected} → {found}", table.name)));
        }
    }
    let counters = |row: (Vec<u8>, i64, i64, i64, i64, Vec<u8>, i64)| -> Counter { (row.0, [row.1, row.2, row.3, row.4, row.6], row.5) };
    let expected: BTreeSet<Counter> = sqlx::query_as(COUNTERS).fetch_all(&mut *source).await?.into_iter().map(counters).collect();
    let found: BTreeSet<Counter> = sqlx::query_as(COUNTERS).fetch_all(&mut *copy).await?.into_iter().map(counters).collect();
    if expected != found {
        return Err(mismatch("계정별 계수기"));
    }
    let expected: BTreeSet<(Vec<u8>, String, String)> = sqlx::query_as(OPEN_ORDERS).fetch_all(&mut *source).await?.into_iter().collect();
    let found: BTreeSet<(Vec<u8>, String, String)> = sqlx::query_as(OPEN_ORDERS).fetch_all(&mut *copy).await?.into_iter().collect();
    if expected != found {
        return Err(mismatch("열린 주문 행"));
    }
    compare_documents(source, copy).await?;
    Ok(verify_in(copy).await?)
}

fn json_of(body: Option<String>) -> Result<Option<serde_json::Value>, MigrateError> {
    body.map(|body| serde_json::from_str(&body).map_err(|error| MigrateError::Value { table: "documents", reason: error.to_string() })).transpose()
}

async fn compare_documents(source: &mut PgConnection, copy: &mut SqliteConnection) -> Result<(), MigrateError> {
    let mut rows = sqlx::query(DOCUMENT_BODIES).fetch(source);
    while let Some(row) = rows.try_next().await? {
        let (owner, kind, id): (Vec<u8>, String, String) = (row.try_get("account_id")?, row.try_get("kind")?, row.try_get("id")?);
        let found: Option<SqliteRow> = sqlx::query("SELECT body FROM documents WHERE account_id = $1 AND kind = $2 AND id = $3").bind(&owner).bind(&kind).bind(&id).fetch_optional(&mut *copy).await?;
        let found = found.ok_or_else(|| mismatch(format!("{kind} 문서가 없습니다")))?;
        if json_of(row.try_get("body")?)? != json_of(found.try_get("body")?)? {
            return Err(mismatch(format!("{kind} 문서 본문")));
        }
    }
    Ok(())
}

async fn open_copy(path: &Path) -> Result<SqliteConnection, sqlx::Error> {
    SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(path).create_if_missing(false).foreign_keys(true)).await
}

async fn read_snapshot(source: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::raw_sql("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY").execute(source).await.map(drop)
}

async fn fill(url: &str, path: &Path) -> Result<Migrated, MigrateError> {
    let mut source = PgConnection::connect(url).await?;
    read_snapshot(&mut source).await?;
    require_known_schema(&mut source).await?;
    let mut copy = open_copy(path).await?;
    sqlx::migrate!("./migrations-sqlite").run(&mut copy).await.map_err(MigrateError::Schema)?;
    let mut writing = copy.begin_with("BEGIN IMMEDIATE").await?;
    let mut rows = Vec::with_capacity(TABLES.len());
    for table in &TABLES {
        rows.push((table.name, copy_table(&mut source, &mut writing, table).await?));
    }
    writing.commit().await?;
    let verified = compare_in(&mut source, &mut copy).await?;
    copy.close().await?;
    source.close().await?;
    Ok(Migrated { rows, verified })
}

pub async fn migrate_postgres(url: &str, target: &Path) -> Result<Migrated, MigrateError> {
    let new = match NewDatabase::reserve(target)? {
        Reservation::Reserved(new) => new,
        Reservation::Taken(path) => return Err(MigrateError::Taken(path)),
    };
    match fill(url, new.path()).await {
        Ok(migrated) => {
            new.publish()?;
            Ok(migrated)
        }
        Err(error) => {
            new.discard();
            Err(error)
        }
    }
}

pub async fn verify_copy(url: &str, copy: &Path) -> Result<Verified, MigrateError> {
    let mut source = PgConnection::connect(url).await?;
    read_snapshot(&mut source).await?;
    let mut copy = open_copy(copy).await?;
    let verified = compare_in(&mut source, &mut copy).await?;
    copy.close().await?;
    source.close().await?;
    Ok(verified)
}
