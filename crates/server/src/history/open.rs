use std::ffi::OsString;
use std::fs::{File, OpenOptions, TryLockError};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous};

use super::schema::{PAGE_SIZE, SCHEMA_STATEMENTS, SCHEMA_VERSION, validate_schema};
use super::types::HistoryError;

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
        if !tokio::fs::try_exists(path).await? {
            return Ok(None);
        }
        let dir = parent_dir(path);
        probe_dir_writable(dir)?;
        let reader = Self::open_existing(path).await?;
        Ok(Some(reader))
    }

    pub(super) async fn open_existing(path: &Path) -> Result<Self, HistoryError> {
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
        let mut conn = pool.acquire().await?;
        validate_schema(&mut conn).await?;
        drop(conn);
        Ok(Self { pool })
    }
}

#[derive(Clone)]
pub struct HistoryWriter {
    pub(super) write: SqlitePool,
    pub(super) read: HistoryReader,
    _lock: Arc<File>,
}

impl HistoryWriter {
    pub async fn open(path: &Path) -> Result<Self, HistoryError> {
        #[cfg(test)]
        {
            Self::open_inner(path, None).await
        }
        #[cfg(not(test))]
        {
            Self::open_inner(path).await
        }
    }

    #[cfg(test)]
    pub(super) async fn open_with_init_hook(path: &Path, barrier: InitBarrier) -> Result<Self, HistoryError> {
        Self::open_inner(path, Some(barrier)).await
    }

    #[cfg(test)]
    async fn open_inner(path: &Path, barrier: Option<InitBarrier>) -> Result<Self, HistoryError> {
        let (dir, file_name, lock_file) = prepare_writer_dir_and_lock(path)?;
        if !tokio::fs::try_exists(path).await? {
            let temp_path = create_initialized_temp(&dir, &file_name).await?;
            if let Some(InitBarrier { ready_tx, proceed_rx }) = barrier {
                let _ = ready_tx.send(());
                let _ = proceed_rx.await;
            }
            publish_temp_db(&temp_path, path, &dir)?;
        }
        open_writer_pools(path, lock_file).await
    }

    #[cfg(not(test))]
    async fn open_inner(path: &Path) -> Result<Self, HistoryError> {
        let (dir, file_name, lock_file) = prepare_writer_dir_and_lock(path)?;
        if !tokio::fs::try_exists(path).await? {
            let temp_path = create_initialized_temp(&dir, &file_name).await?;
            publish_temp_db(&temp_path, path, &dir)?;
        }
        open_writer_pools(path, lock_file).await
    }
}

fn prepare_writer_dir_and_lock(path: &Path) -> Result<(PathBuf, String, File), HistoryError> {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| HistoryError::Io(io::Error::new(io::ErrorKind::InvalidInput, "invalid history path")))?
        .to_owned();
    let dir = parent_dir(path).to_path_buf();
    std::fs::create_dir_all(&dir).map_err(|e| map_dir_error(&dir, e))?;
    probe_dir_writable(&dir)?;
    let lock_file = acquire_lock(path, &dir)?;
    cleanup_stale_init_temps(&dir, &file_name);
    Ok((dir, file_name, lock_file))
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

async fn open_writer_pools(path: &Path, lock_file: File) -> Result<HistoryWriter, HistoryError> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(BUSY_TIMEOUT);
    let write = SqlitePoolOptions::new().max_connections(1).connect_with(options).await?;
    let mut conn = write.acquire().await?;
    validate_schema(&mut conn).await?;
    drop(conn);
    let read = HistoryReader::open_existing(path).await?;
    Ok(HistoryWriter {
        write,
        read,
        _lock: Arc::new(lock_file),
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

fn acquire_lock(path: &Path, dir: &Path) -> Result<File, HistoryError> {
    let lock_path = append_suffix(path, ".lock");
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|e| map_dir_error(dir, e))?;
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            let mut text = String::new();
            let pid = file.read_to_string(&mut text).ok().and_then(|_| text.trim().parse().ok());
            return Err(HistoryError::WriterAlreadyRunning { path: lock_path, pid });
        }
        Err(TryLockError::Error(err)) => return Err(map_dir_error(dir, err)),
    }
    file.set_len(0)?;
    file.seek(SeekFrom::Start(0))?;
    writeln!(file, "{}", std::process::id())?;
    Ok(file)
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
