use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use domain::KstDate;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous};
use tokio::sync::Mutex;

use crate::instance::{InstanceLock, LockError};

use super::schema::{
    PAGE_SIZE, PREVIOUS_SCHEMA_VERSION, SCHEMA_STATEMENTS, SCHEMA_VERSION, UNSEALED_FLOORS_TABLE_SQL, validate_schema,
};
use super::types::{DataKind, HistoryError};
use super::write::upsert_unsealed_floors_in_tx;

const READ_POOL_CONNECTIONS: u32 = 4;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[cfg(test)]
pub(super) struct InitBarrier {
    pub(super) ready_tx: tokio::sync::oneshot::Sender<()>,
    pub(super) proceed_rx: tokio::sync::oneshot::Receiver<()>,
}

#[derive(Clone)]
pub struct HistoryReader {
    pub(super) pool: SqlitePool,
}

impl HistoryReader {
    pub async fn open(path: &Path) -> Result<Option<Self>, HistoryError> {
        let dir = parent_dir(path);
        if !tokio::fs::try_exists(path).await.map_err(|e| map_dir_error(dir, e))? {
            return Ok(None);
        }
        probe_dir_writable(dir)?;
        let pool = connect_read_pool(path).await?;
        let mut conn = pool.acquire().await?;
        let _ = validate_schema(&mut conn).await?;
        drop(conn);
        Ok(Some(Self { pool }))
    }

    async fn open_validated(path: &Path) -> Result<Self, HistoryError> {
        let pool = connect_read_pool(path).await?;
        Ok(Self { pool })
    }
}

#[derive(Clone)]
pub struct HistoryWriter {
    pub(super) write: SqlitePool,
    pub(super) read: HistoryReader,
    pub(super) write_gate: Arc<Mutex<()>>,
    _lock: Arc<InstanceLock>,
}

impl HistoryWriter {
    pub async fn open(path: &Path) -> Result<Self, HistoryError> {
        Self::open_with_v1_unsealed_floors(path, &BTreeMap::new()).await
    }

    pub async fn open_with_v1_unsealed_floors(
        path: &Path,
        legacy_floors: &BTreeMap<DataKind, KstDate>,
    ) -> Result<Self, HistoryError> {
        Self::open_publishing(path, legacy_floors, std::future::ready(())).await
    }

    #[cfg(test)]
    pub(super) async fn open_with_init_hook(path: &Path, barrier: InitBarrier) -> Result<Self, HistoryError> {
        let hold = async move {
            let _ = barrier.ready_tx.send(());
            let _ = barrier.proceed_rx.await;
        };
        Self::open_publishing(path, &BTreeMap::new(), hold).await
    }

    async fn open_publishing(
        path: &Path,
        legacy_floors: &BTreeMap<DataKind, KstDate>,
        before_publish: impl Future<Output = ()>,
    ) -> Result<Self, HistoryError> {
        let (dir, file_name, lock) = prepare_writer_dir_and_lock(path)?;
        if !tokio::fs::try_exists(path).await? {
            let temp_path = create_initialized_temp(&dir, &file_name).await?;
            before_publish.await;
            publish_temp_db(&temp_path, path, &dir)?;
        }
        open_writer_pools(path, lock, legacy_floors).await
    }
}

async fn connect_read_pool(path: &Path) -> Result<SqlitePool, HistoryError> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false)
        .row_buffer_size(4096)
        .pragma("mmap_size", "536870912")
        .busy_timeout(BUSY_TIMEOUT);
    let pool = SqlitePoolOptions::new()
        .max_connections(READ_POOL_CONNECTIONS)
        .connect_with(options)
        .await?;
    Ok(pool)
}

fn prepare_writer_dir_and_lock(path: &Path) -> Result<(PathBuf, String, InstanceLock), HistoryError> {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| HistoryError::Io(io::Error::new(io::ErrorKind::InvalidInput, "invalid history path")))?
        .to_owned();
    let dir = parent_dir(path).to_path_buf();
    std::fs::create_dir_all(&dir).map_err(|e| map_dir_error(&dir, e))?;
    probe_dir_writable(&dir)?;
    let lock_path = append_suffix(path, ".lock");
    let lock = InstanceLock::acquire(&lock_path).map_err(|err| match err {
        LockError::Held { pid, path } => HistoryError::WriterAlreadyRunning { path, pid },
        LockError::Io { error, .. } => map_dir_error(&dir, error),
    })?;
    cleanup_stale_init_temps(&dir, &file_name);
    Ok((dir, file_name, lock))
}

async fn create_initialized_temp(dir: &Path, file_name: &str) -> Result<PathBuf, HistoryError> {
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp_path = dir.join(format!("{file_name}.init-{}-{seq}.tmp", std::process::id()));
    let init_result = init_temp_db(&temp_path).await;
    if let Err(err) = init_result {
        remove_db_and_sidecars(&temp_path);
        return Err(err);
    }
    Ok(temp_path)
}

async fn init_temp_db(temp_path: &Path) -> Result<(), HistoryError> {
    let options = SqliteConnectOptions::new()
        .filename(temp_path)
        .create_if_missing(true)
        .page_size(PAGE_SIZE)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(BUSY_TIMEOUT);
    let pool = SqlitePoolOptions::new().max_connections(1).connect_with(options).await?;

    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    for &statement in SCHEMA_STATEMENTS {
        sqlx::query(statement).execute(&mut *tx).await?;
    }
    sqlx::query("INSERT INTO store_meta (id, schema_version) VALUES (1, ?)")
        .bind(SCHEMA_VERSION)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&pool).await?;
    pool.close().await;

    let _ = std::fs::remove_file(append_suffix(temp_path, "-wal"));
    let _ = std::fs::remove_file(append_suffix(temp_path, "-shm"));
    File::open(temp_path)?.sync_all()?;
    Ok(())
}

fn publish_temp_db(temp_path: &Path, target: &Path, dir: &Path) -> Result<(), HistoryError> {
    if let Err(err) = std::fs::rename(temp_path, target) {
        remove_db_and_sidecars(temp_path);
        return Err(map_dir_error(dir, err));
    }
    if let Ok(dir_file) = File::open(dir) {
        let _ = dir_file.sync_all();
    }
    Ok(())
}

async fn open_writer_pools(
    path: &Path,
    lock: InstanceLock,
    legacy_floors: &BTreeMap<DataKind, KstDate>,
) -> Result<HistoryWriter, HistoryError> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(BUSY_TIMEOUT);
    let write = SqlitePoolOptions::new().max_connections(1).connect_with(options).await?;
    let mut conn = write.acquire().await?;
    let version = validate_schema(&mut conn).await?;
    drop(conn);
    if version == PREVIOUS_SCHEMA_VERSION {
        let pairs: Vec<(DataKind, KstDate)> = legacy_floors.iter().map(|(&kind, &day)| (kind, day)).collect();
        let mut tx = write.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(UNSEALED_FLOORS_TABLE_SQL).execute(&mut *tx).await?;
        upsert_unsealed_floors_in_tx(&mut tx, &pairs).await?;
        sqlx::query("UPDATE store_meta SET schema_version = ?")
            .bind(SCHEMA_VERSION)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    let read = HistoryReader::open_validated(path).await?;
    Ok(HistoryWriter {
        write,
        read,
        write_gate: Arc::new(Mutex::new(())),
        _lock: Arc::new(lock),
    })
}

fn parent_dir(path: &Path) -> &Path {
    match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    }
}

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os = OsString::from(path.as_os_str());
    os.push(suffix);
    PathBuf::from(os)
}

fn is_not_writable(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem)
}

fn map_dir_error(dir: &Path, error: io::Error) -> HistoryError {
    if is_not_writable(&error) {
        HistoryError::DirectoryNotWritable(dir.to_path_buf())
    } else {
        HistoryError::Io(error)
    }
}

fn probe_dir_writable(dir: &Path) -> Result<(), HistoryError> {
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let probe = dir.join(format!(".history-probe-{}-{seq}.tmp", std::process::id()));
    match OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(file) => {
            drop(file);
            let _ = std::fs::remove_file(&probe);
            Ok(())
        }
        Err(err) => Err(map_dir_error(dir, err)),
    }
}

fn cleanup_stale_init_temps(dir: &Path, file_name: &str) {
    let prefix = format!("{file_name}.init-");
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.starts_with(&prefix) && name_str.contains(".tmp") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn remove_db_and_sidecars(path: &Path) {
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(append_suffix(path, "-wal"));
    let _ = std::fs::remove_file(append_suffix(path, "-shm"));
}
