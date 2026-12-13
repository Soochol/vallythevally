use std::collections::{HashMap, HashSet};
use std::fmt;
use std::num::NonZeroU64;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use domain::{KstDate, Ohlcv, Price, StockCode, Volume};
use duckdb::types::Value;
use duckdb::{AccessMode, Config, Connection, OptionalExt, Transaction, params};

use crate::api::{ExcludeKind, Market};
use crate::kiwoom::wire::{MillionWon, ScreenerListing};
use crate::shared_data::{MicroLiveRow, daily_micro_dir};

const SCHEMA_VERSION: i32 = 11;
const PREVIOUS_READ_ONLY_SCHEMA_VERSION: i32 = SCHEMA_VERSION - 1;
const BEFORE_MINUTE_ADJUSTMENTS: i32 = 10;
const MINUTE_ADJUSTMENTS: &str = "CREATE TABLE IF NOT EXISTS minute_adjustments (code VARCHAR PRIMARY KEY, cutoff_day DATE NOT NULL);";
const BEFORE_INDEX_DAILY: i32 = 9;
const INDEX_DAILY: &str = "CREATE TABLE index_daily (index_code VARCHAR NOT NULL, day DATE NOT NULL, close_centi UBIGINT NOT NULL, PRIMARY KEY (index_code, day));";
const BEFORE_LISTING_HISTORY: i32 = 8;
const LISTING_HISTORY: &str = "CREATE TABLE listing_history (code VARCHAR PRIMARY KEY, name VARCHAR NOT NULL, listed_on DATE, excludable_as USMALLINT NOT NULL, market VARCHAR NOT NULL, delisted_on DATE);";
const RECORD_LISTING_HISTORY: &str = "
UPDATE listing_history SET delisted_on = coalesce((SELECT max(day) FROM daily WHERE daily.code = listing_history.code), (SELECT last_day FROM store_meta))
WHERE delisted_on IS NULL AND code NOT IN (SELECT code FROM listed);
INSERT OR REPLACE INTO listing_history SELECT code, name, listed_on, excludable_as, market, NULL FROM listed;
";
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

pub(super) const BOARD: &str = "SELECT code, name, listed_on, excludable_as, market, listed_shares, NULL::DATE AS delisted_on FROM listed
UNION ALL SELECT code, name, listed_on, excludable_as, market, NULL::UBIGINT, delisted_on FROM listing_history WHERE delisted_on IS NOT NULL AND code NOT IN (SELECT code FROM listed)";

pub(super) const LISTING_LOST: &str = "NOT EXISTS (SELECT 1 FROM listed) AND EXISTS (SELECT 1 FROM daily)";

const UNCONFIRMED_ON: &str = "SELECT code FROM listed WHERE NOT coalesce(listed_on > $1, false) AND (code NOT IN (SELECT code FROM daily WHERE day = $1) OR code IN (SELECT code FROM history WHERE refetch))";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreError(pub String);

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for StoreError {}

impl From<duckdb::Error> for StoreError {
    fn from(e: duckdb::Error) -> Self {
        StoreError(e.to_string())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DayBar {
    pub day: KstDate,
    pub ohlcv: Ohlcv,
    pub traded: MillionWon,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tail {
    pub code: StockCode,
    pub listed_on: Option<KstDate>,
    pub last: Option<(KstDate, Price)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentCloses {
    pub latest_day: Option<KstDate>,
    pub closes: HashMap<StockCode, Vec<Price>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentDatedCloses {
    pub latest_day: Option<KstDate>,
    pub closes: HashMap<StockCode, Vec<(KstDate, Price)>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedMeta {
    pub code: StockCode,
    pub name: String,
    pub market: Market,
    pub listed_shares: Option<NonZeroU64>,
    pub is_etf_etn: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MicroSums {
    pub program_net_won: i128,
    pub whale_net_won: i128,
    pub vi_count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DailyMicroProgramRow {
    pub date: KstDate,
    pub program_net_won: i64,
    pub program_share_bps: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Summary {
    pub last_day: Option<KstDate>,
    pub listed: u32,
    pub complete: u32,
    pub unconfirmed: u32,
    pub listing_lost: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RefetchRequest {
    pub code: StockCode,
    pub observed_day: Option<KstDate>,
    pub base_centi: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RefetchTarget {
    pub code: StockCode,
    pub observed_day: Option<KstDate>,
    pub base_centi: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefetchMismatchRecord {
    pub code: StockCode,
    pub name: String,
    pub observed_day: KstDate,
    pub base_centi: u64,
    pub stored_close_centi: u64,
    pub attempts: u16,
    pub last_checked_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefetchSummary {
    pub pending_codes: Vec<StockCode>,
    pub full_refetch: bool,
    pub persistent_mismatches: Vec<RefetchMismatchRecord>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefetchResolution {
    Resolved,
    PersistentMismatch,
}

pub(super) fn base_moved_centi(base: u64, close: u64) -> bool {
    10 * u128::from(base.abs_diff(close)) > 3 * u128::from(close)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listed {
    Present,
    Filled,
    Lost,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Write {
    Extend { code: StockCode, bars: Vec<DayBar>, reached_origin: bool },
    Replace { code: StockCode, bars: Vec<DayBar> },
}

impl Write {
    pub fn last_day(&self) -> Option<KstDate> {
        match self {
            Write::Extend { bars, .. } | Write::Replace { bars, .. } => bars.last().map(|b| b.day),
        }
    }
}

pub(super) fn exclusion_mask(kinds: &[ExcludeKind]) -> u16 {
    kinds.iter().fold(0, |mask, kind| mask | 1 << *kind as u16)
}

pub struct Store {
    path: PathBuf,
    conn: Mutex<Option<Connection>>,
    configured: AtomicBool,
    generation: AtomicU64,
    read_only: bool,
    duckdb_threads: usize,
}

struct ConnGuard<'a>(MutexGuard<'a, Option<Connection>>);

impl Deref for ConnGuard<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        self.0.as_ref().expect("열린 저장소 연결")
    }
}

impl DerefMut for ConnGuard<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        self.0.as_mut().expect("열린 저장소 연결")
    }
}

enum ReadConn<'a> {
    Guarded(ConnGuard<'a>),
    Owned(Connection),
}

impl Deref for ReadConn<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        match self {
            ReadConn::Guarded(guard) => guard,
            ReadConn::Owned(conn) => conn,
        }
    }
}

fn connect_read_only(path: &Path, duckdb_threads: usize) -> Result<Connection, StoreError> {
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

    pub fn pending_read_only(path: PathBuf, duckdb_threads: usize) -> Store {
        let duckdb_threads = crate::config::normalize_duckdb_threads(duckdb_threads);
        Store { path, conn: Mutex::new(None), configured: AtomicBool::new(false), generation: AtomicU64::new(0), read_only: true, duckdb_threads }
    }

    pub fn pending_writer(path: PathBuf, duckdb_threads: usize) -> Store {
        let duckdb_threads = crate::config::normalize_duckdb_threads(duckdb_threads);
        Store { path, conn: Mutex::new(None), configured: AtomicBool::new(false), generation: AtomicU64::new(0), read_only: false, duckdb_threads }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn is_configured(&self) -> bool {
        self.configured.load(Ordering::SeqCst)
    }

    pub fn duckdb_threads(&self) -> usize {
        self.duckdb_threads
    }

    pub fn is_read_only(&self) -> bool {
        self.read_only
    }

    pub fn reopen_read_only(&self, path: &Path) -> Result<(), StoreError> {
        let fresh = connect_read_only(path, self.duckdb_threads)?;
        let mut conn = self.conn.lock().expect("스크리너 저장소 잠금");
        *conn = Some(fresh);
        self.configured.store(true, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn export_copy(&self, target: &Path) -> Result<(), StoreError> {
        self.export_copy_with(target, |file| std::fs::File::open(file)?.sync_all(), sync_directory)
    }

    fn export_copy_with(
        &self,
        target: &Path,
        sync_file: impl FnOnce(&Path) -> std::io::Result<()>,
        sync_dir: impl FnOnce(&Path) -> std::io::Result<()>,
    ) -> Result<(), StoreError> {
        let staging = target.with_extension("staging");
        let wal = staging.with_extension(wal_extension(&staging));
        for file in [&staging, &wal] {
            match std::fs::remove_file(file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(StoreError(format!("{}를 지울 수 없습니다: {e}", file.display()))),
                _ => {}
            }
        }
        let quoted = staging.to_str().ok_or_else(|| StoreError(format!("{}는 UTF-8 경로가 아닙니다", staging.display())))?.replace('\'', "''");
        {
            let conn = self.open_conn()?;
            let source: String = conn.query_row("SELECT current_database()", [], |row| row.get(0))?;
            conn.execute_batch(&format!("ATTACH '{quoted}' AS screener_copy; COPY FROM DATABASE \"{}\" TO screener_copy; DETACH screener_copy;", source.replace('"', "\"\"")))?;
        }
        finalize_staged_copy(&staging, &wal, target, sync_file, sync_dir)
    }

    fn open_conn(&self) -> Result<ConnGuard<'_>, StoreError> {
        let guard = self.conn.lock().expect("스크리너 저장소 잠금");
        if guard.is_none() {
            return Err(StoreError("스크리너 저장소가 아직 열리지 않았습니다".into()));
        }
        Ok(ConnGuard(guard))
    }

    fn read_conn(&self) -> Result<ReadConn<'_>, StoreError> {
        if self.read_only {
            let cloned = {
                let guard = self.conn.lock().expect("스크리너 저장소 잠금");
                let Some(inner) = guard.as_ref() else {
                    return Err(StoreError("스크리너 저장소가 아직 열리지 않았습니다".into()));
                };
                inner.try_clone()?
            };
            return Ok(ReadConn::Owned(cloned));
        }
        Ok(ReadConn::Guarded(self.open_conn()?))
    }

    #[cfg(test)]
    fn conn(&self) -> ConnGuard<'_> {
        self.open_conn().expect("스크리너 저장소 연결")
    }

    pub fn generation(&self) -> u64 {
        if self.read_only {
            return self.generation.load(Ordering::SeqCst);
        }
        let _conn = self.conn.lock().expect("스크리너 저장소 잠금");
        self.generation.load(Ordering::SeqCst)
    }

    pub fn generation_hint(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    pub(super) fn collection_targets(&self) -> Result<(u64, Vec<StockCode>), StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare("SELECT code FROM listed ORDER BY code")?;
        let codes = stmt.query_map([], |row| row.get::<_, String>(0))?.map(|row| stock_code(&row?)).collect::<Result<Vec<_>, _>>()?;
        Ok((self.generation.load(Ordering::SeqCst), codes))
    }

    pub(super) fn reader_at_generation(&self) -> Result<(u64, Connection), StoreError> {
        let conn = self.open_conn()?;
        Ok((self.generation.load(Ordering::SeqCst), conn.try_clone()?))
    }

    pub fn summary(&self) -> Result<Summary, StoreError> {
        let conn = self.read_conn()?;
        let last_day = conn.query_row("SELECT last_day FROM store_meta", [], |row| row.get::<_, Option<i32>>(0))?.map(date_of);
        let (listed, complete, unconfirmed) = conn.query_row(
            &format!(
                "SELECT count(*) FILTER (WHERE NOT unconfirmed), count(*) FILTER (WHERE complete AND NOT unconfirmed), count(*) FILTER (WHERE unconfirmed)
                 FROM (SELECT coalesce(history.complete, false) AS complete, $1 IS NOT NULL AND listed.code IN ({UNCONFIRMED_ON}) AS unconfirmed
                       FROM listed LEFT JOIN history USING (code))"
            ),
            params![last_day.map_or(Value::Null, date_value)],
            |row| Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?, row.get::<_, u32>(2)?)),
        )?;
        let listing_lost = conn.query_row(&format!("SELECT {LISTING_LOST}"), [], |row| row.get(0))?;
        Ok(Summary { last_day, listed, complete, unconfirmed, listing_lost })
    }

    pub fn replace_listing(&self, listing: &[ScreenerListing]) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM listed", [])?;
        append_listing(&tx, listing)?;
        tx.execute_batch(RECORD_LISTING_HISTORY)?;
        tx.execute("DELETE FROM refetch_checks WHERE code NOT IN (SELECT code FROM listed)", [])?;
        tx.execute("DELETE FROM refetch_mismatches WHERE code NOT IN (SELECT code FROM listed)", [])?;
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn listing_lost(&self) -> Result<bool, StoreError> {
        Ok(self.read_conn()?.query_row(&format!("SELECT {LISTING_LOST}"), [], |row| row.get(0))?)
    }

    pub fn fill_lost_listing(&self, listing: &[ScreenerListing]) -> Result<Listed, StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        let lost: bool = tx.query_row(&format!("SELECT {LISTING_LOST}"), [], |row| row.get(0))?;
        let listed = match (lost, listing.is_empty()) {
            (false, _) => Listed::Present,
            (true, true) => Listed::Lost,
            (true, false) => {
                append_listing(&tx, listing)?;
                tx.execute_batch(RECORD_LISTING_HISTORY)?;
                Listed::Filled
            }
        };
        tx.commit()?;
        if listed == Listed::Filled {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        Ok(listed)
    }

    pub fn tails(&self) -> Result<Vec<Tail>, StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare(
            "SELECT listed.code, listed.listed_on, last.day, last.close FROM listed
             LEFT JOIN (SELECT code, max(day) AS day, arg_max(close, day) AS close FROM daily GROUP BY code) AS last USING (code)
             ORDER BY listed.code",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i32>>(1)?, row.get::<_, Option<i32>>(2)?, row.get::<_, Option<u64>>(3)?)))?;
        rows.map(|row| {
            let (code, listed_on, day, close) = row?;
            let last = match (day, close) {
                (Some(day), Some(close)) => Some((date_of(day), price_of(close)?)),
                _ => None,
            };
            Ok(Tail { code: stock_code(&code)?, listed_on: listed_on.map(date_of), last })
        })
        .collect()
    }

    pub fn listed_meta(&self) -> Result<Vec<ListedMeta>, StoreError> {
        let conn = self.read_conn()?;
        let etf_etn_mask = exclusion_mask(&[ExcludeKind::Etf, ExcludeKind::Etn]);
        let mut stmt = conn.prepare("SELECT code, name, market, listed_shares, excludable_as FROM listed ORDER BY code")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, Option<u64>>(3)?, row.get::<_, u16>(4)?))
        })?;
        rows.map(|row| {
            let (code, name, market, listed_shares, excludable_as) = row?;
            Ok(ListedMeta {
                code: stock_code(&code)?,
                name,
                market: market_of(&market)?,
                listed_shares: listed_shares.and_then(NonZeroU64::new),
                is_etf_etn: (excludable_as & etf_etn_mask) != 0,
            })
        })
        .collect()
    }

    pub fn daily_codes(&self) -> Result<Vec<StockCode>, StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare("SELECT DISTINCT code FROM daily ORDER BY code")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| stock_code(&row?)).collect()
    }

    pub fn complete_clean_codes(&self) -> Result<HashSet<StockCode>, StoreError> {
        let conn = self.read_conn()?;
        let full_refetch: bool = conn.query_row("SELECT full_refetch FROM store_meta", [], |row| row.get(0))?;
        if full_refetch {
            return Ok(HashSet::new());
        }
        let mut stmt = conn.prepare(
            "SELECT h.code
             FROM history AS h
             WHERE h.complete = true
               AND h.refetch = false
               AND h.code NOT IN (SELECT code FROM refetch_mismatches)",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| stock_code(&row?)).collect()
    }

    pub fn recent_trading_days(&self, count: usize) -> Result<Vec<KstDate>, StoreError> {
        if count == 0 {
            return Ok(Vec::new());
        }
        let conn = self.read_conn()?;
        let Some(latest_day) = anchored_latest_day(&conn)? else {
            return Ok(Vec::new());
        };
        let mut stmt = conn.prepare("SELECT DISTINCT day FROM daily WHERE day <= ? ORDER BY day DESC LIMIT ?")?;
        let rows = stmt.query_map(params![date_value(latest_day), count as u64], |row| row.get::<_, i32>(0))?;
        let mut days = rows.map(|row| Ok(date_of(row?))).collect::<Result<Vec<_>, StoreError>>()?;
        days.reverse();
        Ok(days)
    }

    pub fn recent_closes(&self, codes: &[StockCode], count: usize) -> Result<RecentCloses, StoreError> {
        let dated = self.fetch_recent_dated_closes(codes, count, true)?;
        let closes = dated
            .closes
            .into_iter()
            .map(|(code, pairs)| (code, pairs.into_iter().map(|(_, close)| close).collect()))
            .collect();
        Ok(RecentCloses { latest_day: dated.latest_day, closes })
    }

    pub fn recent_dated_closes(&self, codes: &[StockCode], count: usize) -> Result<RecentDatedCloses, StoreError> {
        self.fetch_recent_dated_closes(codes, count, false)
    }

    fn fetch_recent_dated_closes(
        &self,
        codes: &[StockCode],
        count: usize,
        require_latest_day: bool,
    ) -> Result<RecentDatedCloses, StoreError> {
        let conn = self.read_conn()?;
        let Some(latest_day) = anchored_latest_day(&conn)? else {
            return Ok(RecentDatedCloses { latest_day: None, closes: HashMap::new() });
        };
        if codes.is_empty() || count == 0 {
            return Ok(RecentDatedCloses { latest_day: Some(latest_day), closes: HashMap::new() });
        }
        let cutoff_raw: Option<i32> = conn.query_row(
            "SELECT min(day) FROM (SELECT DISTINCT day FROM daily WHERE day <= ? ORDER BY day DESC LIMIT ?)",
            params![date_value(latest_day), count as u64],
            |row| row.get(0),
        )?;
        let Some(cutoff_raw) = cutoff_raw else {
            return Ok(RecentDatedCloses { latest_day: Some(latest_day), closes: HashMap::new() });
        };
        let cutoff_day = date_of(cutoff_raw);
        let unique = unique_code_list(codes);
        let mut closes = query_recent_dated_window(&conn, &unique, Some(cutoff_day), latest_day, true, count)?;
        if require_latest_day {
            closes.retain(|_, list| list.first().is_some_and(|(day, _)| *day == latest_day));
        }
        let incomplete: Vec<StockCode> = if require_latest_day {
            closes.iter().filter(|(_, list)| list.len() < count).map(|(code, _)| *code).collect()
        } else {
            unique.iter().copied().filter(|code| closes.get(code).map_or(0, Vec::len) < count).collect()
        };
        if !incomplete.is_empty() {
            let has_older: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM daily WHERE day < ?)", params![date_value(cutoff_day)], |row| row.get(0))?;
            if has_older {
                let older = query_recent_dated_window(&conn, &incomplete, None, cutoff_day, false, count)?;
                for (code, extra) in older {
                    let entry = closes.entry(code).or_default();
                    let need = count.saturating_sub(entry.len());
                    entry.extend(extra.into_iter().take(need));
                }
            }
        }
        Ok(RecentDatedCloses { latest_day: Some(latest_day), closes })
    }

    pub fn bars_from(&self, code: StockCode, from: KstDate) -> Result<Vec<DayBar>, StoreError> {
        self.bars_between(code, from, KstDate::from_days_since_epoch(i64::from(i32::MAX)))
    }

    pub fn bars_between(&self, code: StockCode, from: KstDate, to: KstDate) -> Result<Vec<DayBar>, StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare("SELECT day, open, high, low, close, volume, traded_million_won FROM daily WHERE code = ? AND day >= ? AND day <= ? ORDER BY day")?;
        let rows = stmt.query_map(params![code.as_str(), date_value(from), date_value(to)], |row| {
            Ok((row.get::<_, i32>(0)?, [row.get::<_, u64>(1)?, row.get(2)?, row.get(3)?, row.get(4)?], row.get::<_, u64>(5)?, row.get::<_, u64>(6)?))
        })?;
        rows.map(|row| {
            let (day, [o, h, l, c], v, traded) = row?;
            let ohlcv = Ohlcv::try_new(price_of(o)?, price_of(h)?, price_of(l)?, price_of(c)?, Volume(v)).map_err(|e| StoreError(format!("저장된 봉이 틀렸습니다({code:?}): {e}")))?;
            Ok(DayBar { day: date_of(day), ohlcv, traded: MillionWon(traded) })
        })
        .collect()
    }

    pub fn last_bar_day(&self, code: StockCode) -> Result<Option<KstDate>, StoreError> {
        let conn = self.read_conn()?;
        let day: Option<i32> = conn.query_row("SELECT max(day) FROM daily WHERE code = ?", params![code.as_str()], |row| row.get(0))?;
        Ok(day.map(date_of))
    }

    pub fn write(&self, writes: &[Write]) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        for w in writes {
            let (code, bars) = match w {
                Write::Extend { code, bars, reached_origin } => {
                    if let Some(first) = bars.first() {
                        tx.execute("DELETE FROM daily WHERE code = ? AND day >= ?", params![code.as_str(), date_value(first.day)])?;
                    }
                    tx.execute(
                        "INSERT INTO history VALUES (?, ?, false) ON CONFLICT (code) DO UPDATE SET complete = history.complete OR excluded.complete",
                        params![code.as_str(), reached_origin],
                    )?;
                    (code, bars)
                }
                Write::Replace { code, bars } => {
                    tx.execute("DELETE FROM daily WHERE code = ?", params![code.as_str()])?;
                    tx.execute("DELETE FROM refetch_checks WHERE code = ?", params![code.as_str()])?;
                    tx.execute("DELETE FROM refetch_mismatches WHERE code = ?", params![code.as_str()])?;
                    tx.execute("INSERT INTO history VALUES (?, true, false) ON CONFLICT (code) DO UPDATE SET complete = true, refetch = false", params![code.as_str()])?;
                    (code, bars)
                }
            };
            let mut appender = tx.appender("daily")?;
            for b in bars {
                let o = &b.ohlcv;
                appender.append_row(params![code.as_str(), date_value(b.day), o.open().centi(), o.high().centi(), o.low().centi(), o.close().centi(), o.volume().0, b.traded.0])?;
            }
            appender.flush()?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn calendar_last_day(&self) -> Result<Option<KstDate>, StoreError> {
        Ok(self.read_conn()?.query_row("SELECT max(day) FROM calendar", [], |row| row.get::<_, Option<i32>>(0))?.map(date_of))
    }

    pub fn extend_calendar(&self, days: &[KstDate]) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        {
            let mut appender = tx.appender("calendar")?;
            for &day in days {
                appender.append_row(params![date_value(day)])?;
            }
            appender.flush()?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn index_last_day(&self, index_code: &str) -> Result<Option<KstDate>, StoreError> {
        let day: Option<i32> = self.read_conn()?.query_row("SELECT max(day) FROM index_daily WHERE index_code = ?", params![index_code], |row| row.get(0))?;
        Ok(day.map(date_of))
    }

    pub fn write_index_days(&self, index_code: &str, days: &[(KstDate, u64)]) -> Result<(), StoreError> {
        if days.is_empty() {
            return Ok(());
        }
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        let first = days.iter().map(|(day, _)| *day).min().expect("비어 있지 않다");
        let last = days.iter().map(|(day, _)| *day).max().expect("비어 있지 않다");
        tx.execute("DELETE FROM index_daily WHERE index_code = ? AND day BETWEEN ? AND ?", params![index_code, date_value(first), date_value(last)])?;
        {
            let mut seen = HashSet::new();
            let mut appender = tx.appender("index_daily")?;
            for &(day, close_centi) in days.iter().rev().filter(|(day, _)| seen.insert(*day)) {
                appender.append_row(params![index_code, date_value(day), close_centi])?;
            }
            appender.flush()?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn set_last_day(&self, day: KstDate) -> Result<(), StoreError> {
        let conn = self.open_conn()?;
        conn.execute("UPDATE store_meta SET last_day = ?", params![date_value(day)])?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn mark_refetch(&self) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        let running: bool = tx.query_row("SELECT full_refetch FROM store_meta", [], |row| row.get(0))?;
        if !running {
            tx.execute("INSERT INTO history SELECT DISTINCT code, false, true FROM listed ON CONFLICT (code) DO UPDATE SET refetch = true", [])?;
            tx.execute("UPDATE store_meta SET full_refetch = true", [])?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn require_refetch(&self, requests: &[RefetchRequest], expected_generation: Option<u64>) -> Result<bool, StoreError> {
        let mut conn = self.open_conn()?;
        if expected_generation.is_some_and(|expected| expected != self.generation.load(Ordering::SeqCst)) {
            return Ok(false);
        }
        let tx = conn.transaction()?;
        for req in requests {
            let observed_day = req.observed_day.map_or(Value::Null, date_value);
            let base_centi = req.base_centi.map_or(Value::Null, Value::UBigInt);
            tx.execute("INSERT INTO history VALUES (?, false, true) ON CONFLICT (code) DO UPDATE SET refetch = true", params![req.code.as_str()])?;
            tx.execute(
                "INSERT INTO refetch_checks VALUES (?, ?, ?) ON CONFLICT (code) DO UPDATE SET observed_day = COALESCE(excluded.observed_day, refetch_checks.observed_day), base_centi = COALESCE(excluded.base_centi, refetch_checks.base_centi)",
                params![req.code.as_str(), observed_day, base_centi],
            )?;
            if let Some(day) = req.observed_day {
                tx.execute(
                    "INSERT INTO minute_adjustments VALUES (?, ?) ON CONFLICT (code) DO UPDATE SET cutoff_day = greatest(minute_adjustments.cutoff_day, excluded.cutoff_day)",
                    params![req.code.as_str(), date_value(day)],
                )?;
            }
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(true)
    }

    pub fn clear_mismatches(&self, codes: &[StockCode], expected_generation: Option<u64>) -> Result<bool, StoreError> {
        if self.read_only {
            return Ok(false);
        }
        let mut conn = self.open_conn()?;
        if expected_generation.is_some_and(|expected| expected != self.generation.load(Ordering::SeqCst)) {
            return Ok(false);
        }
        let tx = conn.transaction()?;
        for code in codes {
            tx.execute("DELETE FROM refetch_mismatches WHERE code = ?", params![code.as_str()])?;
            tx.execute("UPDATE history SET refetch = false WHERE code = ? AND code NOT IN (SELECT code FROM refetch_checks)", params![code.as_str()])?;
        }
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(true)
    }

    pub(super) fn resolve_refetch_replace(
        &self,
        code: StockCode,
        bars: &[DayBar],
        observed_day: Option<KstDate>,
        base_centi: Option<u64>,
        checked_at: i64,
    ) -> Result<RefetchResolution, StoreError> {
        let last_bar_day = bars.last().map(|b| b.day);
        let last_close = bars.last().map(|b| b.ohlcv.close().centi());
        let last_traded_close = bars.iter().rev().find(|b| b.ohlcv.volume().0 > 0).map(|b| b.ohlcv.close().centi());
        let persistent = match (observed_day, base_centi, last_bar_day, last_close) {
            (Some(obs_day), Some(base), Some(last_day), Some(close))
                if last_day < obs_day && base_moved_centi(base, close) && last_traded_close.is_some_and(|traded| base_moved_centi(base, traded)) =>
            {
                Some((obs_day, base, close))
            }
            _ => None,
        };
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM daily WHERE code = ?", params![code.as_str()])?;
        {
            let mut appender = tx.appender("daily")?;
            for b in bars {
                let o = &b.ohlcv;
                appender.append_row(params![code.as_str(), date_value(b.day), o.open().centi(), o.high().centi(), o.low().centi(), o.close().centi(), o.volume().0, b.traded.0])?;
            }
            appender.flush()?;
        }
        tx.execute("DELETE FROM refetch_checks WHERE code = ?", params![code.as_str()])?;
        let resolution = match persistent {
            Some((obs_day, base, stored_close)) => {
                tx.execute("INSERT INTO history VALUES (?, true, true) ON CONFLICT (code) DO UPDATE SET complete = true, refetch = true", params![code.as_str()])?;
                tx.execute(
                    "INSERT INTO refetch_mismatches VALUES (?, ?, ?, ?, 1, ?)
                     ON CONFLICT (code) DO UPDATE SET
                         observed_day = excluded.observed_day,
                         base_centi = excluded.base_centi,
                         stored_close_centi = excluded.stored_close_centi,
                         attempts = CASE WHEN refetch_mismatches.observed_day = excluded.observed_day AND refetch_mismatches.base_centi = excluded.base_centi THEN CAST(least(refetch_mismatches.attempts + 1, 65535) AS USMALLINT) ELSE 1 END,
                         last_checked_at = excluded.last_checked_at",
                    params![code.as_str(), date_value(obs_day), base, stored_close, checked_at],
                )?;
                RefetchResolution::PersistentMismatch
            }
            None => {
                tx.execute("DELETE FROM refetch_mismatches WHERE code = ?", params![code.as_str()])?;
                tx.execute("INSERT INTO history VALUES (?, true, false) ON CONFLICT (code) DO UPDATE SET complete = true, refetch = false", params![code.as_str()])?;
                RefetchResolution::Resolved
            }
        };
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(resolution)
    }

    pub(super) fn finish_refetch_attempt(&self, code: StockCode) -> Result<(), StoreError> {
        let mut conn = self.open_conn()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM refetch_checks WHERE code = ?", params![code.as_str()])?;
        tx.execute("DELETE FROM refetch_mismatches WHERE code = ?", params![code.as_str()])?;
        tx.commit()?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn end_full_refetch(&self) -> Result<(), StoreError> {
        let conn = self.open_conn()?;
        conn.execute("UPDATE store_meta SET full_refetch = false", [])?;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub(super) fn refetch_queue(&self, include_mismatches: bool) -> Result<Vec<RefetchTarget>, StoreError> {
        let conn = self.read_conn()?;
        let sql = if include_mismatches {
            "SELECT code, observed_day, base_centi FROM (
                 SELECT rc.code, rc.observed_day, rc.base_centi FROM refetch_checks AS rc JOIN listed USING (code)
                 UNION ALL
                 SELECT rm.code, rm.observed_day, rm.base_centi FROM refetch_mismatches AS rm JOIN listed USING (code) WHERE rm.code NOT IN (SELECT code FROM refetch_checks)
             ) ORDER BY code"
        } else {
            "SELECT rc.code, rc.observed_day, rc.base_centi FROM refetch_checks AS rc JOIN listed USING (code) ORDER BY rc.code"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i32>>(1)?, row.get::<_, Option<u64>>(2)?)))?;
        rows.map(|row| {
            let (code, observed_day, base_centi) = row?;
            Ok(RefetchTarget { code: stock_code(&code)?, observed_day: observed_day.map(date_of), base_centi })
        })
        .collect()
    }

    pub fn refetch_summary(&self) -> Result<RefetchSummary, StoreError> {
        let conn = self.read_conn()?;
        let full_refetch: bool = conn.query_row("SELECT full_refetch FROM store_meta", [], |row| row.get(0))?;
        let pending_codes = {
            let mut stmt = conn.prepare("SELECT rc.code FROM refetch_checks AS rc JOIN listed USING (code) ORDER BY rc.code")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            rows.map(|row| stock_code(&row?)).collect::<Result<Vec<_>, _>>()?
        };
        let persistent_mismatches = load_mismatches(&conn)?;
        Ok(RefetchSummary { pending_codes, full_refetch, persistent_mismatches })
    }

    pub fn backfill_queue(&self, target: KstDate) -> Result<Vec<StockCode>, StoreError> {
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare(
            "SELECT listed.code FROM listed LEFT JOIN history USING (code)
             WHERE NOT coalesce(listed.listed_on > ?, false)
               AND listed.code NOT IN (SELECT code FROM refetch_mismatches)
               AND (coalesce(history.refetch, false) OR (NOT coalesce(history.complete, false) AND listed.code IN (SELECT code FROM daily WHERE day = ?)))
             ORDER BY listed.code",
        )?;
        let rows = stmt.query_map(params![date_value(target), date_value(target)], |row| row.get::<_, String>(0))?;
        rows.map(|code| stock_code(&code?)).collect()
    }

    pub fn ingest_daily_micro(&self, shared_dir: &Path) -> Result<usize, StoreError> {
        if self.read_only {
            return Ok(0);
        }
        let files = list_daily_micro_parquet_files(shared_dir)?;
        let present_dates: HashSet<i32> = files.iter().map(|(date, ..)| *date).collect();

        let mut conn = self.open_conn()?;
        let existing = load_daily_micro_files(&conn)?;
        let mut removed: Vec<i32> = existing.keys().copied().filter(|date| !present_dates.contains(date)).collect();
        removed.sort_unstable();
        let changed: Vec<(i32, PathBuf, u64, i64)> = files
            .into_iter()
            .filter(|(date, _, size, mtime_ns)| existing.get(date) != Some(&(*size, *mtime_ns)))
            .collect();
        if removed.is_empty() && changed.is_empty() {
            return Ok(0);
        }

        let mut updated = 0usize;
        if !removed.is_empty() {
            let tx = conn.transaction()?;
            for date in &removed {
                tx.execute("DELETE FROM daily_micro WHERE date = ?", params![*date])?;
                tx.execute("DELETE FROM daily_micro_files WHERE date = ?", params![*date])?;
            }
            tx.commit()?;
            updated += removed.len();
        }
        for (date, path, size, mtime_ns) in &changed {
            let ingest_result = (|| -> Result<(), duckdb::Error> {
                let tx = conn.transaction()?;
                tx.execute("DELETE FROM daily_micro WHERE date = ?", params![*date])?;
                tx.execute(
                    "INSERT INTO daily_micro (symbol, date, whale_net_won, program_net_won, program_share_bps, foreign_est_net_qty, spoof_cancel_rate_bps, vi_count, vwap_close_gap_bps)
                     SELECT symbol, date, whale_net_won, program_net_won, program_share_bps, foreign_est_net_qty, spoof_cancel_rate_bps, vi_count, vwap_close_gap_bps
                     FROM read_parquet(?)",
                    params![path.to_string_lossy().as_ref()],
                )?;
                tx.execute(
                    "INSERT INTO daily_micro_files VALUES (?, ?, ?) ON CONFLICT (date) DO UPDATE SET size = excluded.size, mtime_ns = excluded.mtime_ns",
                    params![*date, *size, *mtime_ns],
                )?;
                tx.commit()
            })();
            match ingest_result {
                Ok(()) => updated += 1,
                Err(error) => {
                    tracing::warn!(date = *date, path = %path.display(), error = %error, "손상된 일별 미시 parquet 파일을 건너뜁니다");
                }
            }
        }
        if updated > 0 {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        Ok(updated)
    }

    pub(super) fn micro_windows(
        &self,
        as_of: KstDate,
        days_list: &[u32],
        live_today: Option<&HashMap<StockCode, MicroLiveRow>>,
        shared_dir: Option<&Path>,
    ) -> Result<HashMap<u32, HashMap<StockCode, MicroSums>>, StoreError> {
        if days_list.is_empty() {
            return Ok(HashMap::new());
        }
        let max_days = days_list.iter().copied().max().unwrap_or(0) as usize;
        if max_days == 0 {
            return Ok(days_list.iter().map(|&days| (days, HashMap::new())).collect());
        }
        let as_of_date = yyyymmdd(as_of);
        let conn = self.read_conn()?;
        let (ignored_db_dates, changed_parquets) = if self.read_only
            && let Some(dir) = shared_dir
        {
            diff_read_only_daily_micro(&conn, dir)?
        } else {
            (HashSet::new(), HashMap::new())
        };
        let mut trading_days = {
            let mut cal_stmt = conn.prepare(
                "SELECT day FROM (
                     SELECT day FROM calendar WHERE day <= ?
                     UNION
                     SELECT DISTINCT day FROM daily WHERE day <= ?
                 )
                 ORDER BY day DESC
                 LIMIT ?",
            )?;
            let rows = cal_stmt.query_map(params![date_value(as_of), date_value(as_of), max_days as i64], |row| row.get::<_, i32>(0))?;
            rows.map(|row| row.map(date_of)).collect::<Result<Vec<_>, _>>()?
        };
        if trading_days.first() != Some(&as_of) {
            trading_days.insert(0, as_of);
            trading_days.truncate(max_days);
        }
        let exclude_clause = if ignored_db_dates.is_empty() {
            String::new()
        } else {
            let mut sorted: Vec<i32> = ignored_db_dates.iter().copied().collect();
            sorted.sort_unstable();
            let list: Vec<String> = sorted.into_iter().map(|date| date.to_string()).collect();
            format!(" AND date NOT IN ({})", list.join(","))
        };
        let query_sql = format!(
            "SELECT symbol, COALESCE(CAST(sum(program_net_won) AS BIGINT), 0), COALESCE(CAST(sum(whale_net_won) AS BIGINT), 0), COALESCE(CAST(sum(vi_count) AS BIGINT), 0)
             FROM daily_micro
             WHERE date >= ? AND date <= ?{exclude_clause}
             GROUP BY symbol"
        );
        let mut stmt = conn.prepare(&query_sql)?;
        let mut by_days = HashMap::with_capacity(days_list.len());
        let mut window_starts: Vec<(u32, i32)> = Vec::with_capacity(days_list.len());
        let mut min_start_date: Option<i32> = None;
        for &days in days_list {
            if by_days.contains_key(&days) {
                continue;
            }
            let Some(&start_day) = (days as usize).checked_sub(1).and_then(|idx| trading_days.get(idx).or_else(|| trading_days.last())) else {
                by_days.insert(days, HashMap::new());
                continue;
            };
            let start_date = yyyymmdd(start_day);
            window_starts.push((days, start_date));
            min_start_date = Some(min_start_date.map_or(start_date, |current| current.min(start_date)));
            let rows = stmt.query_map(params![start_date, as_of_date], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?))
            })?;
            let mut sums = HashMap::new();
            for row in rows {
                let (symbol, program_net_won, whale_net_won, vi_count) = row?;
                if let Ok(code) = StockCode::parse(&symbol) {
                    sums.insert(
                        code,
                        MicroSums {
                            program_net_won: i128::from(program_net_won),
                            whale_net_won: i128::from(whale_net_won),
                            vi_count: vi_count.clamp(0, i64::from(u32::MAX)) as u32,
                        },
                    );
                }
            }
            by_days.insert(days, sums);
        }
        let mut overlay_has_as_of = false;
        if let Some(min_start) = min_start_date
            && !changed_parquets.is_empty()
        {
            let mut parquet_dates: Vec<(i32, &PathBuf)> = changed_parquets
                .iter()
                .filter_map(|(date, path)| (*date >= min_start && *date <= as_of_date).then_some((*date, path)))
                .collect();
            parquet_dates.sort_unstable_by_key(|(date, _)| *date);
            for (date, path) in parquet_dates {
                match read_parquet_micro_sums(&conn, path) {
                    Ok(rows) => {
                        if date == as_of_date && !rows.is_empty() {
                            overlay_has_as_of = true;
                        }
                        for &(days, start_date) in &window_starts {
                            if date < start_date || date > as_of_date {
                                continue;
                            }
                            if let Some(sums) = by_days.get_mut(&days) {
                                for (code, row) in &rows {
                                    let entry = sums.entry(*code).or_insert(MicroSums {
                                        program_net_won: 0,
                                        whale_net_won: 0,
                                        vi_count: 0,
                                    });
                                    entry.program_net_won += row.program_net_won;
                                    entry.whale_net_won += row.whale_net_won;
                                    entry.vi_count = entry.vi_count.saturating_add(row.vi_count);
                                }
                            }
                        }
                    }
                    Err(error) => {
                        tracing::warn!(date, path = %path.display(), %error, "손상된 일별 미시 parquet 파일을 건너뜁니다");
                    }
                }
            }
        }
        if let Some(live_rows) = live_today
            && !live_rows.is_empty()
        {
            let db_has_as_of = !ignored_db_dates.contains(&as_of_date)
                && conn.query_row("SELECT EXISTS(SELECT 1 FROM daily_micro WHERE date = ?)", params![as_of_date], |row| row.get::<_, bool>(0))?;
            let has_finalized = db_has_as_of || overlay_has_as_of;
            if !has_finalized {
                for (&days, sums) in &mut by_days {
                    if days == 0 {
                        continue;
                    }
                    for (&code, live) in live_rows {
                        let entry = sums.entry(code).or_insert(MicroSums {
                            program_net_won: 0,
                            whale_net_won: 0,
                            vi_count: 0,
                        });
                        entry.program_net_won += i128::from(live.program_net_won);
                        entry.whale_net_won += i128::from(live.whale_net_won);
                        entry.vi_count = entry.vi_count.saturating_add(live.vi_count);
                    }
                }
            }
        }
        Ok(by_days)
    }

    pub fn daily_micro_program_series(
        &self,
        code: StockCode,
        from: Option<KstDate>,
        to: Option<KstDate>,
    ) -> Result<Vec<DailyMicroProgramRow>, StoreError> {
        if let (Some(start), Some(end)) = (from, to)
            && start > end
        {
            return Ok(Vec::new());
        }
        let from_int = from.map_or(i32::MIN, yyyymmdd);
        let to_int = to.map_or(i32::MAX, yyyymmdd);
        let conn = self.read_conn()?;
        let mut stmt = conn.prepare(
            "SELECT date, COALESCE(program_net_won, 0), COALESCE(program_share_bps, 0)
             FROM daily_micro
             WHERE symbol = ? AND date >= ? AND date <= ?
             ORDER BY date ASC",
        )?;
        let rows = stmt.query_map(params![code.as_str(), from_int, to_int], |row| {
            Ok((row.get::<_, i32>(0)?, row.get::<_, i64>(1)?, row.get::<_, i32>(2)?))
        })?;
        rows.map(|row| {
            let (raw_date, program_net_won, program_share_bps) = row?;
            Ok(DailyMicroProgramRow {
                date: date_from_yyyymmdd(raw_date)?,
                program_net_won,
                program_share_bps,
            })
        })
        .collect()
    }

    pub fn has_daily_micro_for_symbol(&self, code: StockCode) -> Result<bool, StoreError> {
        let conn = self.read_conn()?;
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM daily_micro WHERE symbol = ?)",
            params![code.as_str()],
            |row| row.get(0),
        )?)
    }
}

fn unique_code_list(codes: &[StockCode]) -> Vec<StockCode> {
    let mut unique = codes.to_vec();
    unique.sort_unstable();
    unique.dedup();
    unique
}

fn sql_code_list(codes: &[StockCode]) -> String {
    let mut out = String::with_capacity(codes.len().saturating_mul(9));
    for (index, code) in codes.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push('\'');
        out.push_str(code.as_str());
        out.push('\'');
    }
    out
}

fn collect_close_rows<I>(rows: I) -> Result<HashMap<StockCode, Vec<(KstDate, Price)>>, StoreError>
where
    I: Iterator<Item = Result<(String, i32, u64), duckdb::Error>>,
{
    let mut result: HashMap<StockCode, Vec<(KstDate, Price)>> = HashMap::new();
    let mut current: Option<(StockCode, Vec<(KstDate, Price)>)> = None;
    for row in rows {
        let (code_str, day, close) = row?;
        let code = stock_code(&code_str)?;
        let item = (date_of(day), price_of(close)?);
        match current.as_mut() {
            Some((prev_code, list)) if *prev_code == code => list.push(item),
            _ => {
                if let Some((prev_code, list)) = current.replace((code, vec![item])) {
                    result.insert(prev_code, list);
                }
            }
        }
    }
    if let Some((prev_code, list)) = current {
        result.insert(prev_code, list);
    }
    Ok(result)
}

fn query_recent_dated_window(
    conn: &Connection,
    codes: &[StockCode],
    min_day_inclusive: Option<KstDate>,
    max_day: KstDate,
    inclusive_max: bool,
    count: usize,
) -> Result<HashMap<StockCode, Vec<(KstDate, Price)>>, StoreError> {
    if codes.is_empty() || count == 0 {
        return Ok(HashMap::new());
    }
    let op = if inclusive_max { "<=" } else { "<" };
    let min_clause = if min_day_inclusive.is_some() { " AND day >= ?" } else { "" };
    let code_list = sql_code_list(codes);
    let sql = format!(
        "SELECT code, day, close FROM daily WHERE code IN ({code_list}) AND day {op} ?{min_clause} QUALIFY row_number() OVER (PARTITION BY code ORDER BY day DESC) <= ? ORDER BY code, day DESC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let max_val = date_value(max_day);
    let limit = count as u64;
    let map_row = |row: &duckdb::Row<'_>| Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?, row.get::<_, u64>(2)?));
    match min_day_inclusive {
        Some(min_day) => {
            let rows = stmt.query_map(params![max_val, date_value(min_day), limit], map_row)?;
            collect_close_rows(rows)
        }
        None => {
            let rows = stmt.query_map(params![max_val, limit], map_row)?;
            collect_close_rows(rows)
        }
    }
}

fn list_daily_micro_parquet_files(shared_dir: &Path) -> Result<Vec<(i32, PathBuf, u64, i64)>, StoreError> {
    let dir = daily_micro_dir(shared_dir);
    let mut files: Vec<(i32, PathBuf, u64, i64)> = Vec::new();
    match std::fs::read_dir(&dir) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(|error| StoreError(format!("{} 항목을 읽을 수 없습니다: {error}", dir.display())))?;
                let name = entry.file_name();
                let Some(name) = name.to_str() else { continue };
                let Some(stem) = name.strip_suffix(".parquet") else { continue };
                if stem.len() != 8 || !stem.bytes().all(|byte| byte.is_ascii_digit()) {
                    continue;
                }
                let Ok(date) = stem.parse::<i32>() else { continue };
                let metadata = match entry.metadata() {
                    Ok(metadata) if metadata.is_file() => metadata,
                    _ => continue,
                };
                let mtime_ns = metadata
                    .modified()
                    .ok()
                    .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |duration| duration.as_nanos().min(i64::MAX as u128) as i64);
                files.push((date, entry.path(), metadata.len(), mtime_ns));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(StoreError(format!("{}를 읽을 수 없습니다: {error}", dir.display()))),
    }
    files.sort_unstable_by_key(|(date, ..)| *date);
    Ok(files)
}

fn load_daily_micro_files(conn: &Connection) -> Result<HashMap<i32, (u64, i64)>, StoreError> {
    let mut stmt = conn.prepare("SELECT date, size, mtime_ns FROM daily_micro_files")?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, i32>(0)?, (row.get::<_, u64>(1)?, row.get::<_, i64>(2)?))))?;
    Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
}

fn diff_read_only_daily_micro(conn: &Connection, shared_dir: &Path) -> Result<(HashSet<i32>, HashMap<i32, PathBuf>), StoreError> {
    let files = list_daily_micro_parquet_files(shared_dir)?;
    let existing = load_daily_micro_files(conn)?;
    let present_dates: HashSet<i32> = files.iter().map(|(date, ..)| *date).collect();
    let mut ignored: HashSet<i32> = existing.keys().copied().filter(|date| !present_dates.contains(date)).collect();
    let mut changed = HashMap::new();
    for (date, path, size, mtime_ns) in files {
        if existing.get(&date) != Some(&(size, mtime_ns)) {
            ignored.insert(date);
            changed.insert(date, path);
        }
    }
    Ok((ignored, changed))
}

fn read_parquet_micro_sums(conn: &Connection, path: &Path) -> Result<HashMap<StockCode, MicroSums>, duckdb::Error> {
    let mut stmt = conn.prepare(
        "SELECT symbol, COALESCE(CAST(sum(program_net_won) AS BIGINT), 0), COALESCE(CAST(sum(whale_net_won) AS BIGINT), 0), COALESCE(CAST(sum(vi_count) AS BIGINT), 0)
         FROM read_parquet(?)
         GROUP BY symbol",
    )?;
    let rows = stmt.query_map(params![path.to_string_lossy().as_ref()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?))
    })?;
    let mut sums = HashMap::new();
    for row in rows {
        let (symbol, program_net_won, whale_net_won, vi_count) = row?;
        if let Ok(code) = StockCode::parse(&symbol) {
            sums.insert(
                code,
                MicroSums {
                    program_net_won: i128::from(program_net_won),
                    whale_net_won: i128::from(whale_net_won),
                    vi_count: vi_count.clamp(0, i64::from(u32::MAX)) as u32,
                },
            );
        }
    }
    Ok(sums)
}

fn anchored_latest_day(conn: &Connection) -> Result<Option<KstDate>, StoreError> {
    let last_day = conn.query_row("SELECT last_day FROM store_meta", [], |row| row.get::<_, Option<i32>>(0))?.map(date_of);
    if last_day.is_some() {
        return Ok(last_day);
    }
    Ok(conn.query_row("SELECT max(day) FROM daily", [], |row| row.get::<_, Option<i32>>(0))?.map(date_of))
}

fn connect(path: &Path, duckdb_threads: usize) -> Result<Connection, StoreError> {
    let threads = crate::config::normalize_duckdb_threads(duckdb_threads);
    let config = Config::default().enable_autoload_extension(false)?.threads(threads as i64)?;
    Connection::open_with_flags(path, config).map_err(|e| StoreError(format!("{}를 DuckDB로 열 수 없습니다: {e}", path.display())))
}

fn finalize_staged_copy(
    staging: &Path,
    wal: &Path,
    target: &Path,
    sync_file: impl FnOnce(&Path) -> std::io::Result<()>,
    sync_dir: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<(), StoreError> {
    if wal.try_exists().map_err(|e| StoreError(format!("{}를 확인할 수 없습니다: {e}", wal.display())))? {
        return Err(StoreError(format!("사본 내보내기 뒤 WAL 파일({})이 남아 있어 옮기지 않습니다", wal.display())));
    }
    sync_file(staging).map_err(|e| StoreError(format!("{}를 동기화할 수 없습니다: {e}", staging.display())))?;
    std::fs::rename(staging, target).map_err(|e| StoreError(format!("{}를 {}로 옮길 수 없습니다: {e}", staging.display(), target.display())))?;
    let folder = target.parent().filter(|dir| !dir.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    sync_dir(folder).map_err(|e| StoreError(format!("{} 폴더를 동기화할 수 없습니다: {e}", folder.display())))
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

fn sync_directory(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::fs::File::open(dir)?.sync_all()?;
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
    }
    Ok(())
}

fn wal_extension(path: &Path) -> String {
    match path.extension() {
        Some(ext) => format!("{}.wal", ext.to_string_lossy()),
        None => "wal".into(),
    }
}

fn table_count(conn: &Connection) -> Result<u32, StoreError> {
    Ok(conn.query_row("SELECT count(*) FROM duckdb_tables()", [], |row| row.get(0))?)
}

fn stored_version(conn: &Connection) -> Result<Option<i32>, StoreError> {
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

fn table_exists(conn: &Connection, name: &str) -> Result<bool, StoreError> {
    let count: i64 = conn.query_row("SELECT count(*) FROM information_schema.tables WHERE table_name = ?", params![name], |row| row.get(0))?;
    Ok(count > 0)
}

pub(super) fn load_minute_cutoffs(conn: &Connection) -> Result<HashMap<StockCode, KstDate>, StoreError> {
    if !table_exists(conn, "minute_adjustments")? {
        return Ok(HashMap::new());
    }
    let mut stmt = conn.prepare("SELECT code, cutoff_day FROM minute_adjustments")?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?)))?;
    let mut map = HashMap::new();
    for row in rows {
        let (code, day) = row?;
        map.insert(stock_code(&code)?, date_of(day));
    }
    Ok(map)
}

pub(super) fn load_mismatches(conn: &Connection) -> Result<Vec<RefetchMismatchRecord>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT rm.code, listed.name, rm.observed_day, rm.base_centi, rm.stored_close_centi, rm.attempts, rm.last_checked_at
         FROM refetch_mismatches AS rm JOIN listed USING (code) ORDER BY rm.code",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i32>(2)?,
            row.get::<_, u64>(3)?,
            row.get::<_, u64>(4)?,
            row.get::<_, u16>(5)?,
            row.get::<_, i64>(6)?,
        ))
    })?;
    rows.map(|row| {
        let (code, name, observed_day, base_centi, stored_close_centi, attempts, last_checked_at) = row?;
        Ok(RefetchMismatchRecord {
            code: stock_code(&code)?,
            name,
            observed_day: date_of(observed_day),
            base_centi,
            stored_close_centi,
            attempts,
            last_checked_at,
        })
    })
    .collect()
}

fn append_listing(tx: &Transaction, listing: &[ScreenerListing]) -> Result<(), StoreError> {
    let mut seen = HashSet::new();
    let mut appender = tx.appender("listed")?;
    for stock in listing.iter().filter(|s| seen.insert(s.code)) {
        let listed_on = stock.listed_on.map_or(Value::Null, date_value);
        let listed_shares = stock.listed_shares.map(NonZeroU64::get);
        appender.append_row(params![stock.code.as_str(), stock.name, listed_on, exclusion_mask(&stock.excludable_as), market_name(stock.market), listed_shares])?;
    }
    appender.flush()?;
    Ok(())
}

fn market_name(market: Market) -> &'static str {
    match market {
        Market::Kospi => "kospi",
        Market::Kosdaq => "kosdaq",
    }
}

pub(super) fn market_of(name: &str) -> Result<Market, StoreError> {
    match name {
        "kospi" => Ok(Market::Kospi),
        "kosdaq" => Ok(Market::Kosdaq),
        other => Err(StoreError(format!("저장된 시장이 틀렸습니다: {other:?}"))),
    }
}

pub(super) fn date_value(day: KstDate) -> Value {
    Value::Date32(day.days_since_epoch() as i32)
}

pub(super) fn date_of(days: i32) -> KstDate {
    KstDate::from_days_since_epoch(i64::from(days))
}

fn yyyymmdd(day: KstDate) -> i32 {
    day.year() * 10_000 + i32::from(day.month()) * 100 + i32::from(day.day())
}

fn date_from_yyyymmdd(value: i32) -> Result<KstDate, StoreError> {
    if value < 10_000_000 {
        return Err(StoreError(format!("저장된 일별 미시 날짜가 틀렸습니다: {value}")));
    }
    let year = value / 10_000;
    let month = ((value / 100) % 100) as u8;
    let day = (value % 100) as u8;
    KstDate::new(year, month, day).ok_or_else(|| StoreError(format!("저장된 일별 미시 날짜가 틀렸습니다: {value}")))
}

pub(super) fn price_of(centi: u64) -> Result<Price, StoreError> {
    Price::from_centi(centi).ok_or_else(|| StoreError("저장된 가격이 0입니다".into()))
}

pub(super) fn stock_code(code: &str) -> Result<StockCode, StoreError> {
    StockCode::parse(code).map_err(|e| StoreError(format!("저장된 종목코드가 틀렸습니다: {e}")))
}

#[cfg(test)]
mod generation_tests {
    use super::*;

    #[test]
    fn same_day_rewrites_listing_calendar_and_refetch_changes_advance_the_generation() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        let listed = ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) };
        let mut generation = store.generation();
        let mut changed = || {
            let next = store.generation();
            assert!(next > generation);
            generation = next;
        };
        store.replace_listing(std::slice::from_ref(&listed)).unwrap(); changed();
        store.replace_listing(&[listed]).unwrap(); changed();
        store.extend_calendar(&[day]).unwrap(); changed();
        store.set_last_day(day).unwrap(); changed();
        for won in [100, 110] {
            let price = Price::from_centi(won * 100).unwrap();
            let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
            store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap(); changed();
            assert_eq!(store.summary().unwrap().last_day, Some(day));
        }
        store.mark_refetch().unwrap(); changed();
        store.end_full_refetch().unwrap(); changed();
        let (captured, codes) = store.collection_targets().unwrap();
        assert_eq!(captured, store.generation());
        assert_eq!(codes, [code]);
    }

    #[test]
    fn deleting_daily_micro_files_and_directory_advances_generation() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let shared = dir.path().join("shared");
        let micro_dir = daily_micro_dir(&shared);
        std::fs::create_dir_all(&micro_dir).unwrap();
        let write_file = |date: i32| {
            let path = micro_dir.join(format!("{date}.parquet"));
            let config = Config::default().enable_autoload_extension(false).unwrap();
            let conn = Connection::open_in_memory_with_flags(config).unwrap();
            conn.execute_batch(
                "CREATE TABLE tmp (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER);
                 INSERT INTO tmp VALUES (20261105, '300000', 100000000, 200000000, 1000, 0, 0, 1, 0);",
            )
            .unwrap();
            conn.execute("UPDATE tmp SET date = ?", params![date]).unwrap();
            let escaped = path.to_string_lossy().replace('\'', "''");
            conn.execute_batch(&format!("COPY tmp TO '{escaped}' (FORMAT PARQUET);")).unwrap();
            path
        };

        let first = write_file(20_261_105);
        let second = write_file(20_261_106);
        let g0 = store.generation();
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 2);
        let g1 = store.generation();
        assert!(g1 > g0);

        std::fs::remove_file(&second).unwrap();
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 1);
        let g2 = store.generation();
        assert!(g2 > g1);

        std::fs::remove_file(&first).unwrap();
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 1);
        let g3 = store.generation();
        assert!(g3 > g2);
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 0);
        assert_eq!(store.generation(), g3);

        let third = write_file(20_261_106);
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 1);
        let g4 = store.generation();
        assert!(g4 > g3);

        std::fs::remove_file(&third).unwrap();
        std::fs::remove_dir(&micro_dir).unwrap();
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 1);
        assert!(store.generation() > g4);
    }
}

#[cfg(test)]
mod refetch_migration_tests {
    use super::*;

    #[test]
    fn schema_five_upgrade_preserves_daily_calendar_and_unusable_history() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1) }]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        store.extend_calendar(&[day]).unwrap();
        store.set_last_day(day).unwrap();
        store.mark_refetch().unwrap();
        store.end_full_refetch().unwrap();
        store.conn().execute_batch("DROP TABLE daily_micro; DROP TABLE daily_micro_files; DROP TABLE refetch_mismatches; DROP TABLE refetch_checks; DROP TABLE listing_history; DROP TABLE index_daily; DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = 5").unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(upgraded.bars_from(code, day).unwrap(), [bar]);
        assert_eq!(upgraded.calendar_last_day().unwrap(), Some(day));
        assert_eq!(upgraded.summary().unwrap().unconfirmed, 1);
        assert_eq!(upgraded.backfill_queue(day).unwrap(), [code]);
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    #[test]
    fn schema_six_upgrade_adds_daily_micro_and_preserves_existing_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1) }]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        store.extend_calendar(&[day]).unwrap();
        store.set_last_day(day).unwrap();
        store.conn().execute_batch("DROP TABLE daily_micro; DROP TABLE daily_micro_files; DROP TABLE refetch_mismatches; DROP TABLE refetch_checks; CREATE TABLE refetch_checks (code VARCHAR PRIMARY KEY); DROP TABLE listing_history; DROP TABLE index_daily; DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = 6").unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(upgraded.bars_from(code, day).unwrap(), [bar]);
        assert_eq!(upgraded.ingest_daily_micro(dir.path()).unwrap(), 0);
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    #[test]
    fn schema_seven_upgrade_preserves_daily_calendar_micro_and_pending_refetch_checks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1) }]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        store.extend_calendar(&[day]).unwrap();
        store.set_last_day(day).unwrap();
        store.conn().execute_batch(
            "INSERT INTO daily_micro VALUES ('300000', 20261106, 100, 200, 50, 10, 0, 1, 0);
             DROP TABLE refetch_mismatches;
             DROP TABLE refetch_checks;
             CREATE TABLE refetch_checks (code VARCHAR PRIMARY KEY);
             INSERT INTO refetch_checks VALUES ('300000');
             UPDATE history SET refetch = true WHERE code = '300000';
             DROP TABLE listing_history;
             DROP TABLE index_daily;
             DROP TABLE minute_adjustments;
             UPDATE store_meta SET schema_version = 7",
        ).unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(upgraded.bars_from(code, day).unwrap(), [bar]);
        assert_eq!(upgraded.calendar_last_day().unwrap(), Some(day));
        assert!(upgraded.has_daily_micro_for_symbol(code).unwrap());
        assert_eq!(upgraded.summary().unwrap().unconfirmed, 1);
        let queue = upgraded.refetch_queue(false).unwrap();
        assert_eq!(queue, [RefetchTarget { code, observed_day: None, base_centi: None }]);
        let summary = upgraded.refetch_summary().unwrap();
        assert_eq!(summary.pending_codes, [code]);
        assert!(summary.persistent_mismatches.is_empty());
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    fn listing_of(code: StockCode, name: &str, day: KstDate) -> ScreenerListing {
        ScreenerListing { code, name: name.into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kosdaq, listed_shares: NonZeroU64::new(1) }
    }

    fn history(store: &Store) -> Vec<(String, String, Option<i32>)> {
        let conn = store.conn();
        let mut stmt = conn.prepare("SELECT code, name, delisted_on FROM listing_history ORDER BY code").unwrap();
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap().map(Result::unwrap).collect()
    }

    #[test]
    fn schema_eight_upgrade_seeds_the_listing_history_from_the_listed_table() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let (a, b) = (StockCode::parse("300000").unwrap(), StockCode::parse("300010").unwrap());
        store.replace_listing(&[listing_of(a, "가", day), listing_of(b, "나", day)]).unwrap();
        store.conn().execute_batch("DROP TABLE listing_history; DROP TABLE index_daily; DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = 8").unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(history(&upgraded), [("300000".into(), "가".into(), None), ("300010".into(), "나".into(), None)]);
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    #[test]
    fn a_stock_dropped_from_the_listing_stays_in_the_history_until_it_returns() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let (first, last) = (KstDate::new(2026, 11, 5).unwrap(), KstDate::new(2026, 11, 6).unwrap());
        let (a, b) = (StockCode::parse("300000").unwrap(), StockCode::parse("300010").unwrap());
        store.replace_listing(&[listing_of(a, "가", first), listing_of(b, "나", first)]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = |day| DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code: a, bars: vec![bar(first), bar(last)] }, Write::Replace { code: b, bars: vec![bar(first)] }]).unwrap();
        store.set_last_day(last).unwrap();
        store.replace_listing(&[listing_of(a, "가", first)]).unwrap();
        let delisted_on = Some(first.days_since_epoch() as i32);
        assert_eq!(history(&store), [("300000".into(), "가".into(), None), ("300010".into(), "나".into(), delisted_on)], "빠진 날은 그 종목의 마지막 일봉 날");
        assert_eq!(store.bars_from(b, first).unwrap(), [bar(first)], "일봉도 남는다");
        store.replace_listing(&[listing_of(a, "가", first)]).unwrap();
        assert_eq!(history(&store)[1].2, delisted_on, "다시 갱신해도 처음 빠진 날을 지킨다");
        store.replace_listing(&[listing_of(a, "가", first), listing_of(b, "나2", first)]).unwrap();
        assert_eq!(history(&store)[1], ("300010".into(), "나2".into(), None), "다시 상장되면 이력이 지금 목록을 따른다");
    }
}

#[cfg(test)]
mod index_daily_tests {
    use super::*;

    #[test]
    fn schema_nine_upgrade_adds_an_empty_index_table_that_takes_closes_by_index_and_day() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open(&path).unwrap();
        store.conn().execute_batch("DROP TABLE index_daily; DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = 9").unwrap();
        drop(store);
        let upgraded = Store::open(&path).unwrap();
        let version: i32 = upgraded.conn().query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(upgraded.index_last_day("001").unwrap(), None);
        let (d1, d2) = (KstDate::new(2026, 11, 5).unwrap(), KstDate::new(2026, 11, 6).unwrap());
        let generation = upgraded.generation();
        upgraded.write_index_days("001", &[(d1, 250_000), (d2, 251_000)]).unwrap();
        upgraded.write_index_days("001", &[(d2, 252_000)]).unwrap();
        upgraded.write_index_days("101", &[(d1, 80_000)]).unwrap();
        assert!(upgraded.generation() > generation);
        assert_eq!((upgraded.index_last_day("001").unwrap(), upgraded.index_last_day("101").unwrap()), (Some(d2), Some(d1)));
        let rows: Vec<(String, i32, u64)> = {
            let conn = upgraded.conn();
            let mut stmt = conn.prepare("SELECT index_code, day, close_centi FROM index_daily ORDER BY index_code, day").unwrap();
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap().map(Result::unwrap).collect()
        };
        assert_eq!(rows.iter().map(|r| r.2).collect::<Vec<_>>(), [250_000, 252_000, 80_000], "같은 날을 다시 쓰면 바꾼다");
    }
}

#[cfg(test)]
mod daily_micro_program_series_tests {
    use super::*;

    fn write_parquet(shared: &Path, date: i32, rows: &[(&str, i64, i32)]) {
        let micro_dir = daily_micro_dir(shared);
        std::fs::create_dir_all(&micro_dir).unwrap();
        let path = micro_dir.join(format!("{date}.parquet"));
        let config = Config::default().enable_autoload_extension(false).unwrap();
        let conn = Connection::open_in_memory_with_flags(config).unwrap();
        conn.execute_batch(
            "CREATE TABLE tmp (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER);",
        )
        .unwrap();
        let mut appender = conn.appender("tmp").unwrap();
        for &(symbol, program_net_won, program_share_bps) in rows {
            appender.append_row(params![date, symbol, 0i64, program_net_won, program_share_bps, 0i64, 0i32, 0i32, 0i32]).unwrap();
        }
        appender.flush().unwrap();
        drop(appender);
        let escaped = path.to_string_lossy().replace('\'', "''");
        conn.execute_batch(&format!("COPY tmp TO '{escaped}' (FORMAT PARQUET);")).unwrap();
    }

    #[test]
    fn queries_ordered_rows_with_date_filters_and_missing_symbol() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let shared = dir.path().join("shared");
        write_parquet(&shared, 20_261_110, &[("005930", 300_000_000, 1_500), ("000660", -50_000_000, 500)]);
        write_parquet(&shared, 20_261_104, &[("005930", -100_000_000, 800)]);
        write_parquet(&shared, 20_261_106, &[("005930", 250_000_000, 0)]);
        assert_eq!(store.ingest_daily_micro(&shared).unwrap(), 3);

        let samsung = StockCode::parse("005930").unwrap();
        let missing = StockCode::parse("035420").unwrap();
        let d04 = KstDate::new(2026, 11, 4).unwrap();
        let d06 = KstDate::new(2026, 11, 6).unwrap();
        let d10 = KstDate::new(2026, 11, 10).unwrap();

        assert!(store.has_daily_micro_for_symbol(samsung).unwrap());
        assert!(!store.has_daily_micro_for_symbol(missing).unwrap());

        let all = store.daily_micro_program_series(samsung, None, None).unwrap();
        assert_eq!(
            all,
            vec![
                DailyMicroProgramRow { date: d04, program_net_won: -100_000_000, program_share_bps: 800 },
                DailyMicroProgramRow { date: d06, program_net_won: 250_000_000, program_share_bps: 0 },
                DailyMicroProgramRow { date: d10, program_net_won: 300_000_000, program_share_bps: 1_500 },
            ]
        );

        assert_eq!(
            store.daily_micro_program_series(samsung, Some(d06), None).unwrap(),
            vec![
                DailyMicroProgramRow { date: d06, program_net_won: 250_000_000, program_share_bps: 0 },
                DailyMicroProgramRow { date: d10, program_net_won: 300_000_000, program_share_bps: 1_500 },
            ]
        );
        assert_eq!(
            store.daily_micro_program_series(samsung, None, Some(d06)).unwrap(),
            vec![
                DailyMicroProgramRow { date: d04, program_net_won: -100_000_000, program_share_bps: 800 },
                DailyMicroProgramRow { date: d06, program_net_won: 250_000_000, program_share_bps: 0 },
            ]
        );
        assert_eq!(
            store.daily_micro_program_series(samsung, Some(d06), Some(d06)).unwrap(),
            vec![DailyMicroProgramRow { date: d06, program_net_won: 250_000_000, program_share_bps: 0 }]
        );
        assert!(store.daily_micro_program_series(samsung, Some(d10), Some(d04)).unwrap().is_empty());
        assert!(store.daily_micro_program_series(missing, None, None).unwrap().is_empty());
    }
}

#[cfg(test)]
mod read_only_copy_tests {
    use super::*;

    fn filled(path: &Path) -> (Store, StockCode, DayBar) {
        let store = Store::open(path).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("300000").unwrap();
        store.replace_listing(&[ScreenerListing { code, name: "가상".into(), listed_on: Some(day), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1) }]).unwrap();
        let price = Price::from_centi(10000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1000)).unwrap(), traded: MillionWon(1) };
        store.write(&[Write::Replace { code, bars: vec![bar] }]).unwrap();
        (store, code, bar)
    }

    #[test]
    fn bars_between_reads_only_the_inclusive_day_range_and_the_last_day_is_found_apart() {
        let dir = tempfile::tempdir().unwrap();
        let (store, code, first) = filled(&dir.path().join("between.duckdb"));
        let next = |n: i64| DayBar { day: first.day.add_days(n), ..first };
        store.write(&[Write::Extend { code, bars: vec![next(1), next(2), next(3)], reached_origin: false }]).unwrap();
        assert_eq!(store.bars_between(code, first.day.add_days(1), first.day.add_days(2)).unwrap(), [next(1), next(2)]);
        assert_eq!(store.bars_between(code, first.day.add_days(-5), first.day).unwrap(), [first]);
        assert_eq!(store.bars_from(code, first.day.add_days(2)).unwrap(), [next(2), next(3)]);
        assert_eq!(store.last_bar_day(code).unwrap(), Some(first.day.add_days(3)));
        assert_eq!(store.last_bar_day(StockCode::parse("300001").unwrap()).unwrap(), None);
    }

    #[test]
    fn a_copy_opens_read_only_while_the_operator_store_stays_open_and_refuses_writes() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, code, bar) = filled(&dir.path().join("screener.duckdb"));
        let copy = dir.path().join("screener-copy.duckdb");
        operator.export_copy(&copy).unwrap();
        let reader = Store::open_read_only(&copy).unwrap();
        assert!(reader.is_read_only() && !operator.is_read_only());
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar]);
        assert_eq!(reader.ingest_daily_micro(dir.path()).unwrap(), 0);
        assert!(!reader.clear_mismatches(&[code], None).unwrap());
        assert!(reader.conn().execute_batch("CREATE TABLE intruder (x INTEGER)").is_err(), "읽기 전용 연결은 쓰지 못한다");
        assert!(!dir.path().join("screener-copy.staging").exists());
    }

    #[test]
    fn a_missing_or_foreign_copy_is_refused_without_creating_or_deleting_anything() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nested").join("copy.duckdb");
        assert!(Store::open_read_only(&missing).is_err());
        assert!(!dir.path().join("nested").exists(), "없는 경로에 폴더나 파일을 만들지 않는다");
        let (operator, _, _) = filled(&dir.path().join("screener.duckdb"));
        operator.conn().execute_batch("UPDATE store_meta SET schema_version = 1").unwrap();
        let copy = dir.path().join("old.duckdb");
        operator.export_copy(&copy).unwrap();
        assert!(Store::open_read_only(&copy).is_err());
        assert!(copy.is_file(), "판이 다른 사본도 지우지 않는다");
    }

    #[test]
    fn reopening_a_replaced_copy_moves_the_generation_and_shows_the_new_rows() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, code, bar) = filled(&dir.path().join("screener.duckdb"));
        let copy = dir.path().join("copy.duckdb");
        operator.export_copy(&copy).unwrap();
        let reader = Store::open_read_only(&copy).unwrap();
        let before = reader.generation();
        let next_day = KstDate::new(2026, 11, 9).unwrap();
        let later = DayBar { day: next_day, ..bar };
        operator.write(&[Write::Replace { code, bars: vec![bar, later] }]).unwrap();
        operator.export_copy(&copy).unwrap();
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar], "다시 열기 전에는 옛 사본을 본다");
        reader.reopen_read_only(&copy).unwrap();
        assert!(reader.generation() > before);
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar, later]);
    }

    #[test]
    fn screener_store_applies_duckdb_thread_limit_across_open_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let store = Store::open_with_threads(&path, 2).unwrap();
        let rw_threads: i64 = store.conn().query_row("SELECT CAST(current_setting('threads') AS BIGINT)", [], |row| row.get(0)).unwrap();
        assert_eq!(rw_threads, 2);
        assert_eq!(store.duckdb_threads(), 2);

        let copy = dir.path().join("copy.duckdb");
        store.export_copy(&copy).unwrap();
        let reader = Store::open_read_only_with_threads(&copy, 3).unwrap();
        let ro_threads: i64 = reader.conn().query_row("SELECT CAST(current_setting('threads') AS BIGINT)", [], |row| row.get(0)).unwrap();
        assert_eq!(ro_threads, 3);
        reader.reopen_read_only(&copy).unwrap();
        let reopened_threads: i64 = reader.conn().query_row("SELECT CAST(current_setting('threads') AS BIGINT)", [], |row| row.get(0)).unwrap();
        assert_eq!(reopened_threads, 3);
    }

    #[test]
    fn previous_schema_version_copy_opens_read_only_and_loads_edition() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, code, bar) = filled(&dir.path().join("screener.duckdb"));
        operator.set_last_day(bar.day).unwrap();
        operator.conn().execute_batch(&format!("DROP TABLE minute_adjustments; UPDATE store_meta SET schema_version = {PREVIOUS_READ_ONLY_SCHEMA_VERSION}")).unwrap();
        let copy = dir.path().join("prev-copy.duckdb");
        operator.export_copy(&copy).unwrap();

        let reader = Store::open_read_only(&copy).unwrap();
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar]);
        let edition = crate::screener::memory::Edition::load(&reader).unwrap();
        assert_eq!(edition.last_day(), Some(bar.day));

        operator.conn().execute_batch(&format!("UPDATE store_meta SET schema_version = {}", PREVIOUS_READ_ONLY_SCHEMA_VERSION - 1)).unwrap();
        let too_old = dir.path().join("older-copy.duckdb");
        operator.export_copy(&too_old).unwrap();
        assert!(Store::open_read_only(&too_old).is_err());
    }

    #[test]
    fn pending_read_only_store_becomes_configured_when_copy_arrives() {
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().join("later-copy.duckdb");
        let reader = Store::pending_read_only(copy.clone(), 2);
        assert!(reader.is_read_only());
        assert!(!reader.is_configured());
        assert!(reader.summary().is_err());
        assert!(!copy.exists());

        let (operator, code, bar) = filled(&dir.path().join("screener.duckdb"));
        operator.export_copy(&copy).unwrap();
        let before = reader.generation();
        reader.reopen_read_only(&copy).unwrap();
        assert!(reader.is_configured());
        assert!(reader.generation() > before);
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar]);
    }

    #[test]
    fn complete_clean_codes_excludes_incomplete_refetch_mismatch_and_full_refetch() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("clean.duckdb")).unwrap();
        let day = KstDate::new(2026, 11, 6).unwrap();
        let price = Price::from_centi(10_000).unwrap();
        let bar = DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(1) };

        let clean = StockCode::parse("005930").unwrap();
        let incomplete = StockCode::parse("000660").unwrap();
        let needs_refetch = StockCode::parse("035420").unwrap();
        let mismatched = StockCode::parse("051910").unwrap();

        store
            .write(&[
                Write::Replace { code: clean, bars: vec![bar] },
                Write::Extend { code: incomplete, bars: vec![bar], reached_origin: false },
                Write::Replace { code: needs_refetch, bars: vec![bar] },
                Write::Replace { code: mismatched, bars: vec![bar] },
            ])
            .unwrap();
        store
            .require_refetch(&[RefetchRequest { code: needs_refetch, observed_day: Some(day), base_centi: Some(10_000) }], None)
            .unwrap();
        store
            .conn()
            .execute(
                "INSERT INTO refetch_mismatches VALUES (?, ?, 20000, 10000, 1, 1)",
                params![mismatched.as_str(), date_value(day)],
            )
            .unwrap();

        let expected: HashSet<StockCode> = [clean].into_iter().collect();
        assert_eq!(store.complete_clean_codes().unwrap(), expected);

        let copy = dir.path().join("clean-copy.duckdb");
        store.export_copy(&copy).unwrap();
        let reader = Store::open_read_only(&copy).unwrap();
        assert_eq!(reader.complete_clean_codes().unwrap(), expected);

        store.conn().execute("UPDATE store_meta SET full_refetch = true", []).unwrap();
        assert!(store.complete_clean_codes().unwrap().is_empty());
    }

    #[test]
    fn opening_a_newer_schema_version_returns_an_error_and_preserves_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let (store, code, bar) = filled(&path);
        store.conn().execute("UPDATE store_meta SET schema_version = ?", params![SCHEMA_VERSION + 1]).unwrap();
        drop(store);

        let err = Store::open(&path).err().expect("자기보다 새 스키마 판은 오류로 멈춰야 한다");
        assert!(!err.0.is_empty());
        assert!(path.is_file());

        let conn = connect(&path, 1).unwrap();
        assert_eq!(stored_version(&conn).unwrap(), Some(SCHEMA_VERSION + 1));
        let count: i64 = conn.query_row("SELECT count(*) FROM daily WHERE code = ?", params![code.as_str()], |row| row.get(0)).unwrap();
        assert_eq!(count, 1, "새 판 저장소의 일봉 데이터는 지우지 않는다: {:?}", bar.day);
    }

    #[test]
    fn opening_an_old_unmigratable_schema_version_renames_the_old_file_and_starts_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        let (store, code, _bar) = filled(&path);
        store.conn().execute("UPDATE store_meta SET schema_version = 3", []).unwrap();
        drop(store);

        let wal = path.with_extension(wal_extension(&path));
        std::fs::write(&wal, b"old-wal-marker").unwrap();

        let reopened = Store::open(&path).unwrap();
        assert!(reopened.bars_from(code, KstDate::new(2026, 11, 6).unwrap()).unwrap().is_empty());

        let entries: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        let backup = entries.iter().find(|name| name.starts_with("screener.duckdb.old-v3") && !name.ends_with(".wal")).expect("옛 판 파일을 이름 바꿔 남겨야 한다");
        let backup_wal = format!("{backup}.wal");
        assert!(entries.contains(&backup_wal), "함께 있던 WAL 파일도 이름 바꿔 남겨야 한다: {entries:?}");
        assert_eq!(std::fs::read(dir.path().join(&backup_wal)).unwrap(), b"old-wal-marker");
    }

    #[test]
    fn export_copy_syncs_staging_before_rename_and_folder_after_rename() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, _code, _bar) = filled(&dir.path().join("screener.duckdb"));
        let copy = dir.path().join("copy.duckdb");
        std::fs::write(&copy, b"previous-copy").unwrap();

        let events = std::cell::RefCell::new(Vec::new());
        operator
            .export_copy_with(
                &copy,
                |staging| {
                    assert!(staging.ends_with("copy.staging"));
                    assert!(staging.is_file());
                    assert_eq!(std::fs::read(&copy).unwrap(), b"previous-copy", "rename 전에 staging을 sync해야 한다");
                    events.borrow_mut().push("sync_file".to_owned());
                    Ok(())
                },
                |folder| {
                    assert_eq!(folder, dir.path());
                    assert!(!dir.path().join("copy.staging").exists(), "rename 뒤에 폴더를 sync해야 한다");
                    events.borrow_mut().push("sync_dir".to_owned());
                    Ok(())
                },
            )
            .unwrap();
        assert_eq!(events.into_inner(), ["sync_file", "sync_dir"]);
    }

    #[test]
    fn export_copy_aborts_before_rename_when_staging_sync_fails() {
        let dir = tempfile::tempdir().unwrap();
        let (operator, _code, _bar) = filled(&dir.path().join("screener.duckdb"));
        let copy = dir.path().join("copy.duckdb");
        std::fs::write(&copy, b"previous-copy").unwrap();

        let result = operator.export_copy_with(
            &copy,
            |_| Err(std::io::Error::other("injected sync failure")),
            |_| panic!("staging sync 실패 뒤에는 폴더 sync를 부르지 않아야 한다"),
        );
        assert!(result.is_err());
        assert_eq!(std::fs::read(&copy).unwrap(), b"previous-copy");
    }

    #[test]
    fn finalize_staged_copy_refuses_rename_when_staging_wal_remains() {
        let dir = tempfile::tempdir().unwrap();
        let staging = dir.path().join("copy.staging");
        let wal = staging.with_extension(wal_extension(&staging));
        let target = dir.path().join("copy.duckdb");
        std::fs::write(&staging, b"new-staging").unwrap();
        std::fs::write(&wal, b"leftover-wal").unwrap();
        std::fs::write(&target, b"previous-copy").unwrap();

        let err = finalize_staged_copy(
            &staging,
            &wal,
            &target,
            |_| panic!("WAL이 남아 있으면 staging sync로 넘어가지 않아야 한다"),
            |_| panic!("WAL이 남아 있으면 폴더 sync로 넘어가지 않아야 한다"),
        )
        .unwrap_err();
        assert!(!err.0.is_empty());
        assert_eq!(std::fs::read(&target).unwrap(), b"previous-copy");
        assert!(staging.is_file());
        assert!(wal.is_file());
    }

    fn seed_large_store(path: &Path, stocks: usize, days: usize) -> (Store, Vec<StockCode>, KstDate) {
        let store = Store::open_with_threads(path, 2).unwrap();
        let base_day = KstDate::new(2024, 1, 2).unwrap();
        let trading_days: Vec<KstDate> = (0..days).map(|i| base_day.add_days(i as i64)).collect();
        let latest_day = *trading_days.last().unwrap();
        let mut codes = Vec::with_capacity(stocks);
        let mut listing = Vec::with_capacity(stocks);
        for i in 0..stocks {
            let code = StockCode::parse(&format!("{:06}", 100_000 + i)).unwrap();
            codes.push(code);
            listing.push(ScreenerListing {
                code,
                name: format!("종목{i}"),
                listed_on: Some(base_day),
                excludable_as: if i < 30 { vec![ExcludeKind::Etf] } else { vec![] },
                market: Market::Kospi,
                listed_shares: NonZeroU64::new(1_000_000),
            });
        }
        store.replace_listing(&listing).unwrap();
        store.extend_calendar(&trading_days).unwrap();
        let mut conn = store.open_conn().unwrap();
        let tx = conn.transaction().unwrap();
        {
            let mut appender = tx.appender("daily").unwrap();
            for code in &codes {
                for (d_idx, day) in trading_days.iter().enumerate() {
                    let c = 10_000 + (d_idx as u64 * 10);
                    appender.append_row(params![code.as_str(), date_value(*day), c, c + 100, c - 100, c, 10_000_u64, 100_u64]).unwrap();
                }
            }
            appender.flush().unwrap();
        }
        tx.commit().unwrap();
        drop(conn);
        store.set_last_day(latest_day).unwrap();
        (store, codes, latest_day)
    }

    #[test]
    #[ignore]
    fn measure_read_only_concurrent_readers() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let copy = dir.path().join("screener-copy.duckdb");
        let (writer, codes, latest_day) = seed_large_store(&db, 500, 200);
        writer.export_copy(&copy).unwrap();
        let reader = std::sync::Arc::new(Store::open_read_only_with_threads(&copy, 2).unwrap());

        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let holder_store = std::sync::Arc::clone(&reader);
        let holder = std::thread::spawn(move || {
            let _conn = holder_store.read_conn().unwrap();
            entered_tx.send(()).unwrap();
            let _ = done_rx.recv_timeout(std::time::Duration::from_millis(250));
        });
        entered_rx.recv().unwrap();
        let waiter_store = std::sync::Arc::clone(&reader);
        let probe = std::thread::spawn(move || {
            let _ = waiter_store.listed_meta().unwrap();
            let _ = done_tx.send(());
        });
        let waiter_start = std::time::Instant::now();
        holder.join().unwrap();
        let overlap_ok = waiter_start.elapsed() < std::time::Duration::from_millis(200);
        probe.join().unwrap();

        let from = latest_day.add_days(-60);
        let subset: Vec<StockCode> = codes[..20].to_vec();
        let t0 = std::time::Instant::now();
        let mut workers = Vec::new();
        for w in 0..4 {
            let store = std::sync::Arc::clone(&reader);
            let sub = subset.clone();
            workers.push(std::thread::spawn(move || {
                for i in 0..10 {
                    let _ = store.bars_between(sub[(w * 5 + i) % sub.len()], from, latest_day).unwrap();
                    let _ = store.listed_meta().unwrap();
                    let _ = store.recent_closes(&sub[..10], 60).unwrap();
                    let _ = store.generation();
                }
            }));
        }
        for w in workers {
            w.join().unwrap();
        }
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        println!("screener_read_concurrency: overlap_ok={overlap_ok} workers_4x10_ms={elapsed_ms:.2}");
    }

    #[test]
    #[ignore]
    fn measure_recent_closes_scan() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let copy = dir.path().join("screener-copy.duckdb");
        let (writer, codes, _) = seed_large_store(&db, 2000, 500);
        writer.export_copy(&copy).unwrap();
        let reader = Store::open_read_only_with_threads(&copy, 2).unwrap();

        let etf_codes: Vec<StockCode> = codes[..30].to_vec();
        let stock_codes: Vec<StockCode> = codes[30..1530].to_vec();

        let t0 = std::time::Instant::now();
        let mut etf_rows = 0usize;
        for _ in 0..5 {
            let res = reader.recent_closes(&etf_codes, 120).unwrap();
            etf_rows += res.closes.values().map(Vec::len).sum::<usize>();
        }
        let etf_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t1 = std::time::Instant::now();
        let dated = reader.recent_dated_closes(&stock_codes, 220).unwrap();
        let dated_ms = t1.elapsed().as_secs_f64() * 1000.0;
        let dated_rows: usize = dated.closes.values().map(Vec::len).sum();

        println!("screener_recent_closes: etf_30x5_ms={etf_ms:.2} etf_rows={etf_rows} dated_1500x1_ms={dated_ms:.2} dated_rows={dated_rows}");
    }

    #[test]
    fn read_only_concurrent_readers_do_not_block_each_other_or_generation() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        let copy = dir.path().join("screener-copy.duckdb");
        let (writer, code, bar) = filled(&db);
        writer.export_copy(&copy).unwrap();
        let reader = std::sync::Arc::new(Store::open_read_only_with_threads(&copy, 2).unwrap());

        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let holder_store = std::sync::Arc::clone(&reader);
        let holder = std::thread::spawn(move || {
            let conn = holder_store.read_conn().unwrap();
            let count: i64 = conn.query_row("SELECT count(*) FROM daily", [], |row| row.get(0)).unwrap();
            assert_eq!(count, 1);
            entered_tx.send(()).unwrap();
            done_rx.recv_timeout(std::time::Duration::from_secs(2)).expect("다른 읽기 스레드가 막히지 않아야 한다");
        });
        entered_rx.recv().unwrap();
        let initial_gen = reader.generation();
        assert_eq!(reader.listed_meta().unwrap().len(), 1);
        assert_eq!(reader.bars_from(code, bar.day).unwrap(), [bar]);
        assert_eq!(reader.generation(), initial_gen);
        done_tx.send(()).unwrap();
        holder.join().unwrap();
    }

    #[test]
    fn recent_closes_and_dated_closes_filter_by_codes_and_preserve_suspended_history() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let base = KstDate::new(2026, 10, 1).unwrap();
        let days: Vec<KstDate> = (0..10).map(|i| base.add_days(i)).collect();
        let latest = days[9];
        let liquid = StockCode::parse("100001").unwrap();
        let gapped = StockCode::parse("100002").unwrap();
        let stale = StockCode::parse("100003").unwrap();
        let unrequested = StockCode::parse("100004").unwrap();
        let make_bar = |day: KstDate, won: u64| {
            let price = Price::from_centi(won * 100).unwrap();
            DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(100)).unwrap(), traded: MillionWon(1) }
        };
        store.write(&[
            Write::Replace {
                code: liquid,
                bars: days.iter().enumerate().map(|(i, d)| make_bar(*d, 100 + i as u64)).collect(),
            },
            Write::Replace {
                code: gapped,
                bars: vec![make_bar(days[0], 200), make_bar(days[1], 201), make_bar(days[2], 202), make_bar(days[9], 209)],
            },
            Write::Replace {
                code: stale,
                bars: vec![make_bar(days[5], 305), make_bar(days[6], 306)],
            },
            Write::Replace {
                code: unrequested,
                bars: days.iter().map(|d| make_bar(*d, 400)).collect(),
            },
        ]).unwrap();
        store.set_last_day(latest).unwrap();

        let requested = [liquid, gapped, stale, gapped];
        let closes = store.recent_closes(&requested, 3).unwrap();
        assert_eq!(closes.latest_day, Some(latest));
        assert_eq!(closes.closes.keys().collect::<HashSet<_>>(), HashSet::from([&liquid, &gapped]));
        assert_eq!(
            closes.closes[&liquid].iter().map(|p| p.centi()).collect::<Vec<_>>(),
            vec![10900, 10800, 10700]
        );
        assert_eq!(
            closes.closes[&gapped].iter().map(|p| p.centi()).collect::<Vec<_>>(),
            vec![20900, 20200, 20100]
        );

        let dated = store.recent_dated_closes(&requested, 3).unwrap();
        assert_eq!(dated.latest_day, Some(latest));
        assert_eq!(dated.closes.keys().collect::<HashSet<_>>(), HashSet::from([&liquid, &gapped, &stale]));
        assert_eq!(
            dated.closes[&gapped],
            vec![
                (days[9], Price::from_centi(20900).unwrap()),
                (days[2], Price::from_centi(20200).unwrap()),
                (days[1], Price::from_centi(20100).unwrap()),
            ]
        );
        assert_eq!(
            dated.closes[&stale],
            vec![
                (days[6], Price::from_centi(30600).unwrap()),
                (days[5], Price::from_centi(30500).unwrap()),
            ]
        );
        assert!(store.recent_closes(&requested, 0).unwrap().closes.is_empty());
        assert!(store.recent_dated_closes(&[], 3).unwrap().closes.is_empty());
    }
}
