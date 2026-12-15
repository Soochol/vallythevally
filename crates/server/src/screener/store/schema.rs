use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64};

use duckdb::{AccessMode, Config, Connection, OptionalExt, Transaction, params};

use super::{Store, StoreError};

pub(super) const SCHEMA_VERSION: i32 = 11;
pub(super) const PREVIOUS_READ_ONLY_SCHEMA_VERSION: i32 = SCHEMA_VERSION - 1;
pub(super) const BEFORE_MINUTE_ADJUSTMENTS: i32 = 10;
const MINUTE_ADJUSTMENTS: &str = "CREATE TABLE IF NOT EXISTS minute_adjustments (code VARCHAR PRIMARY KEY, cutoff_day DATE NOT NULL);";
const BEFORE_INDEX_DAILY: i32 = 9;
const INDEX_DAILY: &str = "CREATE TABLE index_daily (index_code VARCHAR NOT NULL, day DATE NOT NULL, close_centi UBIGINT NOT NULL, PRIMARY KEY (index_code, day));";
const BEFORE_LISTING_HISTORY: i32 = 8;
const LISTING_HISTORY: &str = "CREATE TABLE listing_history (code VARCHAR PRIMARY KEY, name VARCHAR NOT NULL, listed_on DATE, excludable_as USMALLINT NOT NULL, market VARCHAR NOT NULL, delisted_on DATE);";
const BEFORE_REFETCH_METADATA: i32 = 7;
const BEFORE_DAILY_MICRO: i32 = 6;
const BEFORE_REFETCH_CHECKS: i32 = 5;
const REFETCH_CHECKS: &str = "CREATE TABLE refetch_checks (code VARCHAR PRIMARY KEY, observed_day DATE, base_centi UBIGINT);";
const REFETCH_MISMATCHES: &str = "CREATE TABLE refetch_mismatches (code VARCHAR PRIMARY KEY, observed_day DATE NOT NULL, base_centi UBIGINT NOT NULL, stored_close_centi UBIGINT NOT NULL, attempts USMALLINT NOT NULL, last_checked_at BIGINT NOT NULL);";
const DAILY_MICRO: &str = "
CREATE TABLE daily_micro (symbol VARCHAR, date INTEGER, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER, PRIMARY KEY (symbol, date));
CREATE TABLE daily_micro_files (date INTEGER PRIMARY KEY, size UBIGINT NOT NULL, mtime_ns BIGINT NOT NULL);
";
const BEFORE_LISTED_MARKET_AND_SHARES: i32 = 4;

const LISTED: &str = "CREATE TABLE listed (code VARCHAR NOT NULL, name VARCHAR NOT NULL, listed_on DATE, excludable_as USMALLINT NOT NULL, market VARCHAR NOT NULL, listed_shares UBIGINT);";

const SCHEMA: &str = "
CREATE TABLE store_meta (schema_version INTEGER NOT NULL, last_day DATE, full_refetch BOOLEAN NOT NULL);
CREATE TABLE refetch_checks (code VARCHAR PRIMARY KEY, observed_day DATE, base_centi UBIGINT);
CREATE TABLE refetch_mismatches (code VARCHAR PRIMARY KEY, observed_day DATE NOT NULL, base_centi UBIGINT NOT NULL, stored_close_centi UBIGINT NOT NULL, attempts USMALLINT NOT NULL, last_checked_at BIGINT NOT NULL);
CREATE TABLE history (code VARCHAR PRIMARY KEY, complete BOOLEAN NOT NULL, refetch BOOLEAN NOT NULL);
CREATE TABLE daily (code VARCHAR NOT NULL, day DATE NOT NULL, open UBIGINT NOT NULL, high UBIGINT NOT NULL, low UBIGINT NOT NULL, close UBIGINT NOT NULL, volume UBIGINT NOT NULL, traded_million_won UBIGINT NOT NULL);
CREATE TABLE calendar (day DATE PRIMARY KEY);
";

pub(super) fn connect_read_only(path: &Path, duckdb_threads: usize) -> Result<Connection, StoreError> {
    if !path.is_file() {
        return Err(StoreError(format!("{}에 스크리너 저장소 사본이 없습니다", path.display())));
    }
    let threads = crate::config::normalize_duckdb_threads(duckdb_threads);
    let config = Config::default().access_mode(AccessMode::ReadOnly)?.enable_autoload_extension(false)?.threads(threads as i64)?;
    let conn = Connection::open_with_flags(path, config).map_err(|e| StoreError(format!("{}를 읽기 전용 DuckDB로 열 수 없습니다: {e}", path.display())))?;
    match stored_version(&conn)? {
        Some(v) if v == SCHEMA_VERSION || v == PREVIOUS_READ_ONLY_SCHEMA_VERSION => Ok(conn),
        other => Err(StoreError(format!("{}의 스키마 버전({other:?})이 지원하는 판({PREVIOUS_READ_ONLY_SCHEMA_VERSION}..={SCHEMA_VERSION})과 달라 열지 않습니다", path.display()))),
    }
}

impl Store {
    pub fn open(path: &Path) -> Result<Store, StoreError> {
        Self::open_with_threads(path, crate::config::default_duckdb_threads())
    }

    pub fn open_with_threads(path: &Path, duckdb_threads: usize) -> Result<Store, StoreError> {
        let duckdb_threads = crate::config::normalize_duckdb_threads(duckdb_threads);
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir).map_err(|e| StoreError(format!("{}를 만들 수 없습니다: {e}", dir.display())))?;
        }
        let conn = connect(path, duckdb_threads)?;
        let conn = match stored_version(&conn)? {
            Some(SCHEMA_VERSION) => conn,
            Some(BEFORE_MINUTE_ADJUSTMENTS) => add_minute_adjustments(conn)?,
            Some(BEFORE_INDEX_DAILY) => {
                tracing::info!(path = %path.display(), from = BEFORE_INDEX_DAILY, to = SCHEMA_VERSION, "스크리너 저장소를 올립니다. 지수 일봉 표를 더하고 다음 업데이트에서 채웁니다");
                add_index_daily(conn)?
            }
            Some(BEFORE_LISTING_HISTORY) => {
                tracing::info!(path = %path.display(), from = BEFORE_LISTING_HISTORY, to = SCHEMA_VERSION, "스크리너 저장소를 올립니다. 상장 이력 표를 만들어 지금 종목 목록으로 채웁니다. 상장폐지 종목은 지금부터 보존합니다");
                add_listing_history(conn)?
            }
            Some(BEFORE_REFETCH_METADATA) => add_refetch_metadata(conn)?,
            Some(BEFORE_DAILY_MICRO) => add_daily_micro(conn)?,
            Some(BEFORE_REFETCH_CHECKS) => add_refetch_checks(conn)?,
            Some(BEFORE_LISTED_MARKET_AND_SHARES) => {
                tracing::info!(path = %path.display(), from = BEFORE_LISTED_MARKET_AND_SHARES, to = SCHEMA_VERSION, "스크리너 저장소를 올립니다. 종목 목록 표만 다시 만들고 일봉·이력 상태·관측일 달력·저장소 상태는 그대로 둡니다");
                rebuild_listed(conn)?
            }
            Some(other) if other > SCHEMA_VERSION => {
                return Err(StoreError(format!(
                    "{}의 스키마 버전({other})이 현재 지원하는 판({SCHEMA_VERSION})보다 높아 열지 않습니다",
                    path.display()
                )));
            }
            Some(other) if other >= 0 => {
                drop(conn);
                let backup = rename_old_store(path, other)?;
                tracing::warn!(path = %path.display(), backup = %backup.display(), stored = other, expected = SCHEMA_VERSION, "스크리너 저장소의 옛 스키마 판을 이름 바꿔 남기고 빈 저장소로 시작합니다");
                create(connect(path, duckdb_threads)?)?
            }
            Some(other) => {
                return Err(StoreError(format!(
                    "{}의 스키마 버전({other})이 올바르지 않아 열지 않습니다",
                    path.display()
                )));
            }
            None if table_count(&conn)? == 0 => create(conn)?,
            None => return Err(StoreError(format!("{}는 스크리너 저장소가 아닌 DuckDB 파일입니다. VALLY_SCREENER_DB_PATH를 다른 경로로 주세요", path.display()))),
        };
        Ok(Store { path: path.to_path_buf(), conn: Mutex::new(Some(conn)), configured: AtomicBool::new(true), generation: AtomicU64::new(0), read_only: false, duckdb_threads })
    }

    pub fn open_read_only(path: &Path) -> Result<Store, StoreError> {
        Self::open_read_only_with_threads(path, crate::config::default_duckdb_threads())
    }

    pub fn open_read_only_with_threads(path: &Path, duckdb_threads: usize) -> Result<Store, StoreError> {
        let duckdb_threads = crate::config::normalize_duckdb_threads(duckdb_threads);
        Ok(Store { path: path.to_path_buf(), conn: Mutex::new(Some(connect_read_only(path, duckdb_threads)?)), configured: AtomicBool::new(true), generation: AtomicU64::new(0), read_only: true, duckdb_threads })
    }
}

pub(super) fn connect(path: &Path, duckdb_threads: usize) -> Result<Connection, StoreError> {
    let threads = crate::config::normalize_duckdb_threads(duckdb_threads);
    let config = Config::default().enable_autoload_extension(false)?.threads(threads as i64)?;
    Connection::open_with_flags(path, config).map_err(|e| StoreError(format!("{}를 DuckDB로 열 수 없습니다: {e}", path.display())))
}

fn backup_path(path: &Path, version: i32, attempt: u32) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    if attempt == 0 {
        name.push(format!(".old-v{version}"));
    } else {
        name.push(format!(".old-v{version}-{attempt}"));
    }
    PathBuf::from(name)
}

fn rename_old_store(path: &Path, version: i32) -> Result<PathBuf, StoreError> {
    let wal = path.with_extension(wal_extension(path));
    for attempt in 0u32.. {
        let backup = backup_path(path, version, attempt);
        let backup_wal = backup.with_extension(wal_extension(&backup));
        if backup.exists() || backup_wal.exists() {
            continue;
        }
        std::fs::rename(path, &backup).map_err(|e| StoreError(format!("{}의 이름을 {}로 바꿀 수 없습니다: {e}", path.display(), backup.display())))?;
        match std::fs::rename(&wal, &backup_wal) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(StoreError(format!("{}의 이름을 {}로 바꿀 수 없습니다: {e}", wal.display(), backup_wal.display())));
            }
            _ => {}
        }
        return Ok(backup);
    }
    unreachable!()
}

pub(super) fn wal_extension(path: &Path) -> String {
    match path.extension() {
        Some(ext) => format!("{}.wal", ext.to_string_lossy()),
        None => "wal".into(),
    }
}

fn table_count(conn: &Connection) -> Result<u32, StoreError> {
    Ok(conn.query_row("SELECT count(*) FROM duckdb_tables()", [], |row| row.get(0))?)
}

pub(super) fn stored_version(conn: &Connection) -> Result<Option<i32>, StoreError> {
    let has_meta: u32 = conn.query_row("SELECT count(*) FROM duckdb_tables() WHERE table_name = 'store_meta'", [], |row| row.get(0))?;
    if has_meta == 0 {
        return Ok(None);
    }
    Ok(conn.query_row("SELECT schema_version FROM store_meta", [], |row| row.get::<_, i32>(0)).optional()?.or(Some(0)))
}

fn create(mut conn: Connection) -> Result<Connection, StoreError> {
    let tx = conn.transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.execute_batch(DAILY_MICRO)?;
    tx.execute_batch(LISTED)?;
    tx.execute_batch(LISTING_HISTORY)?;
    tx.execute_batch(INDEX_DAILY)?;
    tx.execute_batch(MINUTE_ADJUSTMENTS)?;
    tx.execute("INSERT INTO store_meta VALUES (?, NULL, false)", params![SCHEMA_VERSION])?;
    tx.commit()?;
    Ok(conn)
}

fn rebuild_listed(mut conn: Connection) -> Result<Connection, StoreError> {
    let tx = conn.transaction()?;
    tx.execute_batch(REFETCH_CHECKS)?;
    tx.execute_batch(REFETCH_MISMATCHES)?;
    tx.execute_batch(DAILY_MICRO)?;
    tx.execute_batch("DROP TABLE listed")?;
    tx.execute_batch(LISTED)?;
    start_listing_history(&tx)?;
    tx.execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION])?;
    tx.commit()?;
    Ok(conn)
}

fn add_listing_history(mut conn: Connection) -> Result<Connection, StoreError> {
    let tx = conn.transaction()?;
    start_listing_history(&tx)?;
    tx.execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION])?;
    tx.commit()?;
    Ok(conn)
}

fn start_listing_history(tx: &Transaction) -> Result<(), StoreError> {
    tx.execute_batch(LISTING_HISTORY)?;
    tx.execute_batch("INSERT INTO listing_history SELECT DISTINCT ON (code) code, name, listed_on, excludable_as, market, NULL FROM listed")?;
    tx.execute_batch(INDEX_DAILY)?;
    tx.execute_batch(MINUTE_ADJUSTMENTS)?;
    Ok(())
}

fn add_index_daily(mut conn: Connection) -> Result<Connection, StoreError> {
    let tx = conn.transaction()?;
    tx.execute_batch(INDEX_DAILY)?;
    tx.execute_batch(MINUTE_ADJUSTMENTS)?;
    tx.execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION])?;
    tx.commit()?;
    Ok(conn)
}

fn add_minute_adjustments(mut conn: Connection) -> Result<Connection, StoreError> {
    let tx = conn.transaction()?;
    tx.execute_batch(MINUTE_ADJUSTMENTS)?;
    tx.execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION])?;
    tx.commit()?;
    Ok(conn)
}

fn add_refetch_checks(mut conn: Connection) -> Result<Connection, StoreError> {
    let tx = conn.transaction()?;
    tx.execute_batch(REFETCH_CHECKS)?;
    tx.execute_batch(REFETCH_MISMATCHES)?;
    tx.execute_batch(DAILY_MICRO)?;
    start_listing_history(&tx)?;
    tx.execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION])?;
    tx.commit()?;
    Ok(conn)
}

fn add_daily_micro(mut conn: Connection) -> Result<Connection, StoreError> {
    let tx = conn.transaction()?;
    tx.execute_batch(DAILY_MICRO)?;
    upgrade_refetch_metadata_in_tx(&tx)?;
    start_listing_history(&tx)?;
    tx.execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION])?;
    tx.commit()?;
    Ok(conn)
}

fn add_refetch_metadata(mut conn: Connection) -> Result<Connection, StoreError> {
    let tx = conn.transaction()?;
    upgrade_refetch_metadata_in_tx(&tx)?;
    start_listing_history(&tx)?;
    tx.execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION])?;
    tx.commit()?;
    Ok(conn)
}

fn upgrade_refetch_metadata_in_tx(tx: &Transaction) -> Result<(), StoreError> {
    tx.execute_batch("ALTER TABLE refetch_checks ADD COLUMN observed_day DATE; ALTER TABLE refetch_checks ADD COLUMN base_centi UBIGINT;")?;
    tx.execute_batch(REFETCH_MISMATCHES)?;
    Ok(())
}
