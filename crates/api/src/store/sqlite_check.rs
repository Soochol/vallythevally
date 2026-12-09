use crate::secrets::random_bytes;
use contract::audit::{AuditHash, AuditRecord, ChainBreak, verify_chain};
use contract::ticket::AccountId;
use futures_util::future::BoxFuture;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, Row, SqliteConnection};
use std::fmt;
use std::io::Read;
use std::path::{Path, PathBuf};

const CHAIN_PAGE: i64 = 1_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Verified {
    pub accounts: u64,
    pub audit_records: u64,
    pub closing_accounts: u64,
}

#[derive(Debug)]
pub enum CheckError {
    Integrity(String),
    ForeignKey { table: String },
    Chain { account: String, broken: ChainBreak, after_seq: i64 },
    Head { account: String, recorded_seq: i64, found_seq: i64 },
    Malformed(&'static str),
    Database(sqlx::Error),
}

impl fmt::Display for CheckError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CheckError::Integrity(finding) => write!(f, "integrity_check 실패: {finding}"),
            CheckError::ForeignKey { table } => write!(f, "foreign_key_check 실패: {table}"),
            CheckError::Chain { account, broken, after_seq } => write!(f, "계정 {account}의 감사 사슬이 {after_seq}번 뒤에서 끊겼다: {broken}"),
            CheckError::Head { account, recorded_seq, found_seq } => write!(f, "계정 {account}의 감사 머리가 사슬과 다르다(기록 {recorded_seq}번, 사슬 {found_seq}번)"),
            CheckError::Malformed(column) => write!(f, "{column} 값을 읽지 못했다"),
            CheckError::Database(error) => write!(f, "저장 파일을 읽지 못했다: {error}"),
        }
    }
}

impl std::error::Error for CheckError {}

impl From<sqlx::Error> for CheckError {
    fn from(error: sqlx::Error) -> CheckError {
        CheckError::Database(error)
    }
}

fn hash(bytes: Vec<u8>, column: &'static str) -> Result<AuditHash, CheckError> {
    bytes.try_into().map(AuditHash::from_bytes).map_err(|_| CheckError::Malformed(column))
}

async fn verify_account(connection: &mut SqliteConnection, owner: &[u8], name: &str, recorded_seq: i64, recorded_head: AuditHash) -> Result<u64, CheckError> {
    let mut head = AuditHash::GENESIS;
    let mut seq = 0;
    let mut records_seen = 0;
    loop {
        let rows = sqlx::query("SELECT seq, prev_hash, hash, entry FROM audit_log WHERE account_id = $1 AND seq > $2 ORDER BY seq LIMIT $3").bind(owner).bind(seq).bind(CHAIN_PAGE).fetch_all(&mut *connection).await?;
        if rows.is_empty() {
            break;
        }
        let records = rows
            .into_iter()
            .map(|row| Ok(AuditRecord { seq: row.try_get("seq")?, prev_hash: hash(row.try_get("prev_hash")?, "audit_log.prev_hash")?, hash: hash(row.try_get("hash")?, "audit_log.hash")?, entry: row.try_get("entry")? }))
            .collect::<Result<Vec<_>, CheckError>>()?;
        head = verify_chain(head, seq, &records).map_err(|broken| CheckError::Chain { account: name.to_owned(), broken, after_seq: seq })?;
        seq = records.last().map_or(seq, |record| record.seq);
        records_seen += records.len() as u64;
    }
    if seq != recorded_seq || head != recorded_head {
        return Err(CheckError::Head { account: name.to_owned(), recorded_seq, found_seq: seq });
    }
    Ok(records_seen)
}

pub(super) async fn verify_in(connection: &mut SqliteConnection) -> Result<Verified, CheckError> {
    let findings: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check").fetch_all(&mut *connection).await?;
    if findings != ["ok"] {
        return Err(CheckError::Integrity(findings.join("; ")));
    }
    if let Some(violation) = sqlx::query("PRAGMA foreign_key_check").fetch_optional(&mut *connection).await? {
        return Err(CheckError::ForeignKey { table: violation.try_get(0)? });
    }
    let accounts = sqlx::query("SELECT id, audit_seq, audit_head, EXISTS (SELECT 1 FROM account_closures WHERE account_id = id) AS closing FROM accounts").fetch_all(&mut *connection).await?;
    let mut verified = Verified::default();
    for row in accounts {
        verified.accounts += 1;
        if row.try_get::<bool, _>("closing")? {
            verified.closing_accounts += 1;
            continue;
        }
        let owner: Vec<u8> = row.try_get("id")?;
        let name = <[u8; 16]>::try_from(owner.as_slice()).map(|bytes| AccountId::from_bytes(bytes).to_base64url()).map_err(|_| CheckError::Malformed("accounts.id"))?;
        let head = hash(row.try_get("audit_head")?, "accounts.audit_head")?;
        verified.audit_records += verify_account(connection, &owner, &name, row.try_get("audit_seq")?, head).await?;
    }
    Ok(verified)
}

struct SnapshotGuard {
    dir: Option<PathBuf>,
}

impl Drop for SnapshotGuard {
    fn drop(&mut self) {
        if let Some(dir) = &self.dir {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

struct Snapshot {
    connection: SqliteConnection,
    guard: SnapshotGuard,
}

impl Snapshot {
    fn direct(connection: SqliteConnection) -> Snapshot {
        Snapshot { connection, guard: SnapshotGuard { dir: None } }
    }

    async fn close(self) -> Result<(), sqlx::Error> {
        let closed = self.connection.close().await;
        drop(self.guard);
        closed
    }
}

fn sidecar_path(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn has_nonempty_file(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

const SQLITE_HEADER_WRITE_VERSION: usize = 18;
const SQLITE_HEADER_READ_VERSION: usize = 19;
const WAL_FORMAT_VERSION: u8 = 2;
const SQLITE_PERM: i32 = 3;
const SQLITE_READONLY: i32 = 8;
const SQLITE_CANTOPEN: i32 = 14;
const SQLITE_IOERR_ACCESS: i32 = 3338;
const SQLITE_IOERR_SHMOPEN: i32 = 4618;
const SQLITE_IOERR_SHMSIZE: i32 = 4874;
const SQLITE_IOERR_SHMLOCK: i32 = 5130;
const SQLITE_IOERR_SHMMAP: i32 = 5386;

fn is_wal_header(path: &Path) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else { return false };
    let mut header = [0u8; 20];
    file.read_exact(&mut header).is_ok()
        && (header[SQLITE_HEADER_WRITE_VERSION] == WAL_FORMAT_VERSION || header[SQLITE_HEADER_READ_VERSION] == WAL_FORMAT_VERSION)
}

fn is_readonly_open_error(error: &sqlx::Error) -> bool {
    let sqlx::Error::Database(database) = error else { return false };
    let Some(code) = database.code().and_then(|text| text.parse::<i32>().ok()) else { return false };
    let primary = code & 0xff;
    matches!(primary, SQLITE_PERM | SQLITE_READONLY | SQLITE_CANTOPEN)
        || matches!(code, SQLITE_IOERR_ACCESS | SQLITE_IOERR_SHMOPEN | SQLITE_IOERR_SHMSIZE | SQLITE_IOERR_SHMLOCK | SQLITE_IOERR_SHMMAP)
}

fn create_private_staging_dir() -> std::io::Result<PathBuf> {
    let base = std::env::temp_dir();
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    for _ in 0..16 {
        let suffix: String = random_bytes::<8>().iter().map(|byte| format!("{byte:02x}")).collect();
        let dir = base.join(format!("tikk-api-snap-{suffix}"));
        match builder.create(&dir) {
            Ok(()) => return Ok(dir),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "임시 검사 폴더를 만들지 못했다"))
}

fn copy_staged_file(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::copy(from, to)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(to, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

async fn open_readonly_probed(path: &Path, foreign_keys: bool) -> Result<SqliteConnection, sqlx::Error> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .read_only(true)
        .busy_timeout(super::sqlite::BUSY_TIMEOUT)
        .foreign_keys(foreign_keys);
    let mut connection = SqliteConnection::connect_with(&options).await?;
    if let Err(error) = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM sqlite_master").fetch_one(&mut connection).await {
        let _ = connection.close().await;
        return Err(error);
    }
    Ok(connection)
}

async fn stage_and_open(path: &Path, sidecar_suffix: Option<&str>, foreign_keys: bool) -> Result<Snapshot, sqlx::Error> {
    let dir = create_private_staging_dir()?;
    let guard = SnapshotGuard { dir: Some(dir.clone()) };
    let staged_db = dir.join("source.db");
    copy_staged_file(path, &staged_db)?;
    if let Some(suffix) = sidecar_suffix {
        copy_staged_file(&sidecar_path(path, suffix), &sidecar_path(&staged_db, suffix))?;
    }
    let options = SqliteConnectOptions::new().filename(&staged_db).create_if_missing(false).foreign_keys(foreign_keys);
    let connection = SqliteConnection::connect_with(&options).await?;
    Ok(Snapshot { connection, guard })
}

async fn open_snapshot(path: &Path, foreign_keys: bool) -> Result<Snapshot, sqlx::Error> {
    let real_path = std::fs::canonicalize(path)?;
    let wal = sidecar_path(&real_path, "-wal");
    let shm = sidecar_path(&real_path, "-shm");
    let journal = sidecar_path(&real_path, "-journal");
    let has_shm = shm.exists();
    let has_wal = has_nonempty_file(&wal);
    let has_journal = has_nonempty_file(&journal);
    if has_shm {
        return match open_readonly_probed(&real_path, foreign_keys).await {
            Ok(connection) => Ok(Snapshot::direct(connection)),
            Err(error) if is_readonly_open_error(&error) => stage_and_open(&real_path, has_wal.then_some("-wal"), foreign_keys).await,
            Err(error) => Err(error),
        };
    }
    if has_wal {
        return stage_and_open(&real_path, Some("-wal"), foreign_keys).await;
    }
    if has_journal {
        return match open_readonly_probed(&real_path, foreign_keys).await {
            Ok(connection) => Ok(Snapshot::direct(connection)),
            Err(error) if is_readonly_open_error(&error) => stage_and_open(&real_path, Some("-journal"), foreign_keys).await,
            Err(error) => Err(error),
        };
    }
    if is_wal_header(&real_path) {
        let options = SqliteConnectOptions::new().filename(&real_path).create_if_missing(false).read_only(true).immutable(true).foreign_keys(foreign_keys);
        let connection = SqliteConnection::connect_with(&options).await?;
        return Ok(Snapshot::direct(connection));
    }
    open_readonly_probed(&real_path, foreign_keys).await.map(Snapshot::direct)
}

pub(super) async fn with_snapshot<T, E, F>(path: &Path, foreign_keys: bool, work: F) -> Result<T, E>
where
    E: From<sqlx::Error>,
    F: for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<T, E>>,
{
    let mut snapshot = open_snapshot(path, foreign_keys).await?;
    let outcome = work(&mut snapshot.connection).await;
    let closed = snapshot.close().await;
    match (outcome, closed) {
        (Ok(value), Ok(())) => Ok(value),
        (Err(error), _) => Err(error),
        (Ok(_), Err(error)) => Err(error.into()),
    }
}

pub async fn verify_database(path: &Path) -> Result<Verified, CheckError> {
    with_snapshot(path, true, |connection| {
        Box::pin(async move {
            let mut snapshot = connection.begin().await?;
            let verified = verify_in(&mut snapshot).await?;
            snapshot.commit().await?;
            Ok(verified)
        })
    })
    .await
}
