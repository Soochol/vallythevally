mod export;
mod read;
mod schema;
#[cfg(test)]
mod tests;
mod write;

use std::collections::HashMap;
use std::fmt;
use std::num::NonZeroU64;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use domain::{KstDate, Ohlcv, Price, StockCode};
use duckdb::types::Value;
use duckdb::Connection;

use crate::api::{ExcludeKind, Market};
use crate::kiwoom::wire::MillionWon;

pub(super) use read::MicroRefresh;
pub(super) use write::load_daily_micro_files;

pub(super) type MicroFiles = HashMap<i32, (u64, i64)>;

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

impl Store {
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

    fn open_conn(&self) -> Result<ConnGuard<'_>, StoreError> {
        let guard = self.conn.lock().expect("조건검색 저장소 잠금");
        if guard.is_none() {
            return Err(StoreError("조건검색 저장소가 아직 열리지 않았습니다".into()));
        }
        Ok(ConnGuard(guard))
    }

    fn read_conn(&self) -> Result<ReadConn<'_>, StoreError> {
        if self.read_only {
            let cloned = {
                let guard = self.conn.lock().expect("조건검색 저장소 잠금");
                let Some(inner) = guard.as_ref() else {
                    return Err(StoreError("조건검색 저장소가 아직 열리지 않았습니다".into()));
                };
                inner.try_clone()?
            };
            return Ok(ReadConn::Owned(cloned));
        }
        Ok(ReadConn::Guarded(self.open_conn()?))
    }

    #[cfg(test)]
    fn conn(&self) -> ConnGuard<'_> {
        self.open_conn().expect("조건검색 저장소 연결")
    }

    pub fn generation(&self) -> u64 {
        if self.read_only {
            return self.generation.load(Ordering::SeqCst);
        }
        let _conn = self.conn.lock().expect("조건검색 저장소 잠금");
        self.generation.load(Ordering::SeqCst)
    }

    pub fn generation_hint(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }
}

pub(super) fn load_minute_cutoffs(conn: &Connection) -> Result<HashMap<StockCode, KstDate>, StoreError> {
    let schema_version: i32 = conn.query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0))?;
    if schema_version <= schema::BEFORE_MINUTE_ADJUSTMENTS {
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

pub(super) fn yyyymmdd(day: KstDate) -> i32 {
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
