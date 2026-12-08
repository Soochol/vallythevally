use super::sqlite_check::{CheckError, Verified, verify_in, with_snapshot};
use super::sqlite_new_file::{NewDatabase, Reservation};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};
use std::fmt;
use std::path::{Path, PathBuf};

pub const RESTORE_VERSION_JUMP: i64 = 1 << 32;

#[derive(Debug)]
pub enum RestoreError {
    NoBackup(PathBuf),
    Taken(PathBuf),
    UnusablePath(PathBuf),
    Check(CheckError),
    Database(sqlx::Error),
    Io(std::io::Error),
}

impl fmt::Display for RestoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RestoreError::NoBackup(path) => write!(f, "백업 파일이 없습니다: {}", path.display()),
            RestoreError::Taken(path) => write!(f, "이미 있는 파일은 덮어쓰지 않습니다: {}", path.display()),
            RestoreError::UnusablePath(path) => write!(f, "UTF-8 경로만 씁니다: {}", path.display()),
            RestoreError::Check(error) => write!(f, "백업 검증 실패: {error}"),
            RestoreError::Database(error) => write!(f, "저장 파일을 다루지 못했습니다: {error}"),
            RestoreError::Io(error) => write!(f, "파일을 다루지 못했습니다: {error}"),
        }
    }
}

impl std::error::Error for RestoreError {}

impl From<sqlx::Error> for RestoreError {
    fn from(error: sqlx::Error) -> RestoreError {
        RestoreError::Database(error)
    }
}

impl From<CheckError> for RestoreError {
    fn from(error: CheckError) -> RestoreError {
        RestoreError::Check(error)
    }
}

impl From<std::io::Error> for RestoreError {
    fn from(error: std::io::Error) -> RestoreError {
        RestoreError::Io(error)
    }
}

async fn fill(backup: &Path, copy: &Path) -> Result<Verified, RestoreError> {
    let into = copy.to_str().ok_or_else(|| RestoreError::UnusablePath(copy.to_path_buf()))?.to_owned();
    with_snapshot(backup, false, move |source| {
        Box::pin(async move {
            sqlx::query("VACUUM INTO $1").bind(&into).execute(source).await?;
            Ok::<(), RestoreError>(())
        })
    })
    .await?;
    let mut restored = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(copy).create_if_missing(false).foreign_keys(true)).await?;
    let outcome: Result<Verified, RestoreError> = async {
        let verified = verify_in(&mut restored).await?;
        sqlx::query("UPDATE accounts SET order_version = order_version + $1, document_seq = document_seq + $1, purged_through_seq = document_seq + $1 WHERE NOT EXISTS (SELECT 1 FROM account_closures WHERE account_id = id)")
            .bind(RESTORE_VERSION_JUMP)
            .execute(&mut restored)
            .await?;
        Ok(verified)
    }
    .await;
    let closed = restored.close().await;
    match (outcome, closed) {
        (Ok(verified), Ok(())) => Ok(verified),
        (Err(error), _) => Err(error),
        (Ok(_), Err(error)) => Err(error.into()),
    }
}

pub async fn restore_database(backup: &Path, target: &Path) -> Result<Verified, RestoreError> {
    if !backup.is_file() {
        return Err(RestoreError::NoBackup(backup.to_path_buf()));
    }
    let new = match NewDatabase::reserve(target)? {
        Reservation::Reserved(new) => new,
        Reservation::Taken(path) => return Err(RestoreError::Taken(path)),
    };
    match fill(backup, new.path()).await {
        Ok(verified) => {
            new.publish()?;
            Ok(verified)
        }
        Err(error) => {
            new.discard();
            Err(error)
        }
    }
}
