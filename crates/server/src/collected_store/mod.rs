mod cache;
mod day_index;

use std::io::ErrorKind;
use std::path::Path;
use std::sync::{Arc, Mutex};

use duckdb::{Config, Connection};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::hoga_archive::HogaArchive;

pub(crate) use cache::StampLru;
pub(crate) use day_index::{DayIndexCache, DayIndexState, FileStamp, StockCoverage, read_path_stamp, read_stamp};

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;
pub const DUCKDB_THREADS_ENV: &str = "VALLY_DUCKDB_THREADS";
pub const DEFAULT_DUCKDB_THREADS: usize = 4;
pub const MAX_DUCKDB_THREADS: usize = 64;
const MAX_CONCURRENT_QUERIES: usize = 2;

pub fn parse_duckdb_threads(raw: &str) -> Option<usize> {
    raw.trim().parse::<usize>().ok().filter(|&n| (1..=MAX_DUCKDB_THREADS).contains(&n))
}

pub fn default_duckdb_threads() -> usize {
    std::env::var(DUCKDB_THREADS_ENV)
        .ok()
        .as_deref()
        .and_then(parse_duckdb_threads)
        .unwrap_or(DEFAULT_DUCKDB_THREADS)
}

pub fn normalize_duckdb_threads(threads: usize) -> usize {
    threads.clamp(1, MAX_DUCKDB_THREADS)
}

pub struct CollectedStore {
    day_index: DayIndexCache,
    archive: Arc<HogaArchive>,
    permits: Arc<Semaphore>,
    duckdb_threads: usize,
    db: Mutex<Option<Connection>>,
}

impl CollectedStore {
    pub fn new() -> Arc<Self> {
        Self::with_threads(default_duckdb_threads())
    }

    pub fn with_threads(duckdb_threads: usize) -> Arc<Self> {
        Arc::new(Self {
            day_index: DayIndexCache::new(),
            archive: Arc::new(HogaArchive::new()),
            permits: Arc::new(Semaphore::new(MAX_CONCURRENT_QUERIES)),
            duckdb_threads: normalize_duckdb_threads(duckdb_threads),
            db: Mutex::new(None),
        })
    }

    pub(crate) fn connect(&self) -> Result<Connection, String> {
        let mut guard = self.db.lock().expect("수집 저장소 DuckDB 잠금");
        if guard.is_none() {
            *guard = Some(open_in_memory(self.duckdb_threads)?);
        }
        guard
            .as_ref()
            .expect("수집 저장소 DuckDB 초기화됨")
            .try_clone()
            .map_err(|e| format!("DuckDB 연결 복제 실패: {e}"))
    }

    pub(crate) fn archive(&self) -> &Arc<HogaArchive> {
        &self.archive
    }

    pub(crate) fn available_dates(&self, data_dir: &Path) -> Result<Vec<String>, String> {
        self.day_index.available_dates(data_dir)
    }

    pub(crate) fn collected_days(&self, data_dir: &Path, stock_code: &str) -> Result<Vec<String>, String> {
        self.day_index.collected_days(data_dir, stock_code)
    }

    pub(crate) fn load_day_index(&self, data_dir: &Path, date: &str) -> Result<(Option<FileStamp>, DayIndexState), String> {
        self.day_index.load(data_dir, date)
    }

    pub(crate) async fn acquire_permit(&self) -> Result<OwnedSemaphorePermit, String> {
        self.permits.clone().acquire_owned().await.map_err(|e| e.to_string())
    }
}

pub(crate) fn fnv1a_bucket(symbol: &str, buckets: u64) -> u64 {
    let mut hash = FNV_OFFSET_BASIS;
    for byte in symbol.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash % buckets
}

pub(crate) fn bucket_file_name(symbol: &str, buckets: u64) -> String {
    format!("{:03}.parquet", fnv1a_bucket(symbol, buckets))
}

pub(crate) fn open_in_memory(threads: usize) -> Result<Connection, String> {
    let threads = normalize_duckdb_threads(threads);
    let config = Config::default()
        .enable_autoload_extension(false)
        .and_then(|cfg| cfg.threads(threads as i64))
        .map_err(|e| format!("DuckDB 설정 실패: {e}"))?;
    Connection::open_in_memory_with_flags(config).map_err(|e| format!("DuckDB 연결 실패: {e}"))
}

pub(crate) fn open_connection() -> Result<Connection, String> {
    open_in_memory(default_duckdb_threads())
}

pub(crate) fn file_exists(path: &Path) -> Result<bool, String> {
    match std::fs::metadata(path) {
        Ok(meta) => Ok(meta.is_file()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{}를 확인할 수 없습니다: {e}", path.display())),
    }
}

pub(crate) fn path_str(path: &Path) -> Result<&str, String> {
    path.to_str().ok_or_else(|| format!("UTF-8 경로가 아닙니다: {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samsung_bucket_is_56() {
        assert_eq!(fnv1a_bucket("005930_AL", 64), 56);
        assert_eq!(bucket_file_name("005930_AL", 64), "056.parquet");
    }

    #[tokio::test]
    async fn shared_store_caps_total_concurrent_permits_at_two() {
        let store = CollectedStore::new();
        let p1 = store.acquire_permit().await.unwrap();
        let p2 = store.acquire_permit().await.unwrap();
        assert!(store.permits.try_acquire().is_err());
        drop(p1);
        assert!(store.permits.try_acquire().is_ok());
        drop(p2);
    }

    #[test]
    fn shared_store_caps_duckdb_threads_and_reuses_one_in_memory_database() {
        let store = CollectedStore::with_threads(2);
        let first = store.connect().unwrap();
        let threads: i64 = first.query_row("SELECT CAST(current_setting('threads') AS BIGINT)", [], |row| row.get(0)).unwrap();
        assert_eq!(threads, 2);
        first.execute_batch("CREATE TABLE reuse_probe (v INTEGER); INSERT INTO reuse_probe VALUES (42);").unwrap();

        let second = store.connect().unwrap();
        let seen: i64 = second.query_row("SELECT v FROM reuse_probe", [], |row| row.get(0)).unwrap();
        assert_eq!(seen, 42);
        drop(first);
        drop(second);

        let handles: Vec<_> = (0..4)
            .map(|i| {
                let store = Arc::clone(&store);
                std::thread::spawn(move || {
                    for _ in 0..8 {
                        let conn = store.connect().unwrap();
                        let val: i64 = conn.query_row("SELECT v + ? FROM reuse_probe", duckdb::params![i as i64], |row| row.get(0)).unwrap();
                        assert_eq!(val, 42 + i as i64);
                    }
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap();
        }
    }

    #[test]
    fn parse_duckdb_threads_bounds_values() {
        assert_eq!(parse_duckdb_threads("1"), Some(1));
        assert_eq!(parse_duckdb_threads(" 4 "), Some(4));
        assert_eq!(parse_duckdb_threads("64"), Some(64));
        assert_eq!(parse_duckdb_threads("0"), None);
        assert_eq!(parse_duckdb_threads("65"), None);
        assert_eq!(parse_duckdb_threads("-1"), None);
        assert_eq!(parse_duckdb_threads("abc"), None);
    }
}
