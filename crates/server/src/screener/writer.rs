use std::fs::{OpenOptions, TryLockError};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use super::Screener;
use crate::instance::{InstanceLock, LockError};

const LOCK_SUFFIX: &str = ".writer.lock";

#[derive(Debug)]
pub enum WriterError {
    ReadOnly,
    Held { pid: Option<u32>, path: PathBuf },
    Unavailable { path: PathBuf, error: std::io::Error },
}

impl std::fmt::Display for WriterError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ReadOnly => formatter.write_str("사본 모드에서는 스크리너 저장소에 쓸 수 없습니다"),
            Self::Held { pid: Some(pid), path } => write!(formatter, "다른 프로세스가 스크리너 저장소에 쓰고 있습니다(pid {pid}, {})", path.display()),
            Self::Held { pid: None, path } => write!(formatter, "다른 프로세스가 스크리너 저장소에 쓰고 있습니다({})", path.display()),
            Self::Unavailable { path, error } => write!(formatter, "스크리너 저장소 쓰기 잠금 파일을 만들 수 없습니다({}): {error}", path.display()),
        }
    }
}

impl std::error::Error for WriterError {}

pub fn writer_lock_path(database: &Path) -> PathBuf {
    let mut name = database.as_os_str().to_owned();
    name.push(LOCK_SUFFIX);
    PathBuf::from(name)
}

pub fn acquire_writer_lock(database: &Path) -> Result<InstanceLock, WriterError> {
    match InstanceLock::acquire(&writer_lock_path(database)) {
        Ok(lock) => Ok(lock),
        Err(LockError::Held { pid, path }) => Err(WriterError::Held { pid, path }),
        Err(LockError::Io { path, error }) => Err(WriterError::Unavailable { path, error }),
    }
}

pub fn writer_held_elsewhere(database: &Path) -> Option<WriterError> {
    let path = writer_lock_path(database);
    let mut file = match OpenOptions::new().read(true).write(true).open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => return Some(WriterError::Unavailable { path, error }),
    };
    match file.try_lock() {
        Ok(()) => None,
        Err(TryLockError::WouldBlock) => {
            let mut text = String::new();
            let pid = file.read_to_string(&mut text).ok().and_then(|_| text.trim().parse().ok());
            Some(WriterError::Held { pid, path })
        }
        Err(TryLockError::Error(error)) => Some(WriterError::Unavailable { path, error }),
    }
}

#[derive(Default)]
pub(super) struct WriterSeat(Mutex<Option<InstanceLock>>);

impl WriterSeat {
    fn claim(&self, database: &Path) -> Result<(), WriterError> {
        let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if held.is_none() {
            *held = Some(acquire_writer_lock(database)?);
        }
        Ok(())
    }

    fn adopt(&self, lock: InstanceLock) {
        let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if held.is_none() {
            *held = Some(lock);
        }
    }
}

impl Screener {
    pub fn claim_writer(&self) -> Result<(), WriterError> {
        if self.is_copy_mode() {
            return Err(WriterError::ReadOnly);
        }
        self.writer.claim(self.store.path())
    }

    pub fn writer_held_elsewhere(&self) -> Option<WriterError> {
        writer_held_elsewhere(self.store.path())
    }

    pub fn hold_writer(&self, lock: InstanceLock) {
        self.writer.adopt(lock);
    }

    pub(super) fn may_write(&self) -> bool {
        if self.is_copy_mode() || !self.is_configured() {
            return false;
        }
        match self.claim_writer() {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(%error, "스크리너 저장소의 쓰는 쪽을 쥘 수 없어 업데이트를 띄우지 않습니다");
                false
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{WriterError, acquire_writer_lock, writer_held_elsewhere, writer_lock_path};

    #[test]
    fn probe_reports_held_without_creating_lock_file_when_absent() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("screener.duckdb");
        assert!(writer_held_elsewhere(&db).is_none());
        assert!(!writer_lock_path(&db).exists());

        let held = acquire_writer_lock(&db).unwrap();
        match writer_held_elsewhere(&db) {
            Some(WriterError::Held { pid, .. }) => assert_eq!(pid, Some(std::process::id())),
            other => panic!("Held가 아님: {other:?}"),
        }
        drop(held);
        assert!(writer_held_elsewhere(&db).is_none());
    }
}
