mod cache;
mod day_index;
pub mod manifest;
pub mod r2;
pub mod remote;
pub mod warm;

use std::io::ErrorKind;
use std::path::Path;
use std::sync::{Arc, Mutex};

use duckdb::{Config, Connection};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::config::{default_duckdb_threads, normalize_duckdb_threads};
use crate::hoga_archive::HogaArchive;

pub(crate) use cache::StampLru;
pub(crate) use day_index::{DayIndexCache, DayIndexState, StockCoverage, read_stamp};
pub(crate) use shared_data::file_stamp::{FileStamp, read_path_stamp};

const MAX_CONCURRENT_QUERIES: usize = 2;
const INVALIDATED_DATABASE: &str = "database has been invalidated";

pub(crate) trait StoreReadError {
    fn unavailable(reason: String) -> Self;
    fn reason(&self) -> Option<&str>;
}

impl StoreReadError for String {
    fn unavailable(reason: String) -> Self {
        reason
    }

    fn reason(&self) -> Option<&str> {
        Some(self)
    }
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

    pub(crate) fn read<T, E: StoreReadError>(&self, query: impl Fn(&Connection) -> Result<T, E>) -> Result<T, E> {
        let shared = self.shared_connection().map_err(E::unavailable)?;
        self.read_on(shared, query)
    }

    pub(crate) fn read_on<T, E: StoreReadError>(&self, shared: Connection, query: impl Fn(&Connection) -> Result<T, E>) -> Result<T, E> {
        match query(&shared) {
            Err(error) if error.reason().is_some_and(|reason| reason.contains(INVALIDATED_DATABASE)) => {
                self.discard_invalidated();
                query(&self.connect_isolated().map_err(E::unavailable)?)
            }
            outcome => outcome,
        }
    }

    pub(crate) fn connect_probed(&self) -> Result<Connection, String> {
        let shared = self.shared_connection()?;
        if shared.execute_batch("SELECT 1").is_ok() {
            return Ok(shared);
        }
        self.discard_invalidated();
        self.shared_connection()
    }

    #[cfg(test)]
    pub(crate) fn connect(&self) -> Result<Connection, String> {
        self.shared_connection()
    }

    fn shared_connection(&self) -> Result<Connection, String> {
        let mut guard = self.db.lock().expect("수집 저장소 DuckDB 잠금");
        if let Some(Ok(connection)) = guard.as_ref().map(Connection::try_clone) {
            return Ok(connection);
        }
        guard
            .insert(open_in_memory(self.duckdb_threads)?)
            .try_clone()
            .map_err(|e| format!("DuckDB 연결 복제 실패: {e}"))
    }

    fn discard_invalidated(&self) {
        let mut guard = self.db.lock().expect("수집 저장소 DuckDB 잠금");
        if let Some(Err(error)) = guard.as_ref().map(|db| db.execute_batch("SELECT 1")) {
            tracing::warn!(%error, "수집 저장소 DuckDB가 쓸 수 없게 되어 새로 엽니다");
            *guard = None;
        }
    }

    pub(crate) fn connect_isolated(&self) -> Result<Connection, String> {
        open_in_memory(self.duckdb_threads)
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

    #[cfg(test)]
    pub(crate) fn available_permits(&self) -> usize {
        self.permits.available_permits()
    }
}

pub(crate) fn fnv1a_bucket(symbol: &str, buckets: u64) -> u64 {
    crate::shared_data::fnv1a_bucket(symbol, buckets as usize) as u64
}

pub(crate) fn bucket_file_name(symbol: &str, buckets: u64) -> String {
    format!("{:03}.parquet", fnv1a_bucket(symbol, buckets))
}

fn open_in_memory(threads: usize) -> Result<Connection, String> {
    let threads = normalize_duckdb_threads(threads);
    let config = Config::default()
        .enable_autoload_extension(false)
        .and_then(|cfg| cfg.threads(threads as i64))
        .map_err(|e| format!("DuckDB 설정 실패: {e}"))?;
    Connection::open_in_memory_with_flags(config).map_err(|e| format!("DuckDB 연결 실패: {e}"))
}

pub(crate) fn file_exists(path: &Path) -> Result<bool, String> {
    files_exist(&[path]).pop().expect("경로 하나에는 결과 하나가 있다")
}

pub(crate) fn files_exist(paths: &[&Path]) -> Vec<Result<bool, String>> {
    let local: Vec<Option<Result<bool, String>>> = paths
        .iter()
        .map(|path| match std::fs::metadata(path) {
            Ok(meta) => {
                if meta.is_file() {
                    remote::note_use(path);
                }
                Some(Ok(meta.is_file()))
            }
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => Some(Err(format!("{}를 확인할 수 없습니다: {e}", path.display()))),
        })
        .collect();
    let absent: Vec<&Path> = paths.iter().zip(&local).filter(|(_, known)| known.is_none()).map(|(path, _)| *path).collect();
    let mut fetched = remote::fetch_files(&absent).into_iter();
    local.into_iter().map(|known| known.unwrap_or_else(|| fetched.next().expect("없는 경로마다 결과가 하나다"))).collect()
}

pub(crate) fn all_files_exist<const N: usize>(paths: [&Path; N]) -> Result<[bool; N], String> {
    let found = files_exist(&paths).into_iter().collect::<Result<Vec<_>, _>>()?;
    Ok(found.try_into().expect("경로마다 결과가 하나다"))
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
        assert_eq!(crate::config::parse_duckdb_threads("1"), Some(1));
        assert_eq!(crate::config::parse_duckdb_threads(" 4 "), Some(4));
        assert_eq!(crate::config::parse_duckdb_threads("64"), Some(64));
        assert_eq!(crate::config::parse_duckdb_threads("0"), None);
        assert_eq!(crate::config::parse_duckdb_threads("65"), None);
        assert_eq!(crate::config::parse_duckdb_threads("-1"), None);
        assert_eq!(crate::config::parse_duckdb_threads("abc"), None);
    }
}
