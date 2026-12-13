use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::SystemTime;

use domain::KstTime;
use serde::de::DeserializeOwned;

use super::format::{DataKind, Envelope, FORMAT_VERSION, HeaderOnly, Loaded, SNAPSHOT_EXTENSION, newest_file};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Signature {
    path: PathBuf,
    modified: Option<SystemTime>,
    len: u64,
    identity: u64,
}

impl Signature {
    pub(super) fn of(path: PathBuf, meta: &Metadata) -> Self {
        Signature { path, modified: meta.modified().ok(), len: meta.len(), identity: super::format::file_identity(meta) }
    }
}

pub struct Board<B> {
    kind: DataKind,
    current: RwLock<Option<Arc<Loaded<B>>>>,
    errors: AtomicU64,
    seen: Mutex<Option<Signature>>,
}

impl<B: DeserializeOwned> Board<B> {
    pub fn new(kind: DataKind) -> Self {
        Board { kind, current: RwLock::new(None), errors: AtomicU64::new(0), seen: Mutex::new(None) }
    }

    pub fn current(&self) -> Option<Arc<Loaded<B>>> {
        self.current.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn errors(&self) -> u64 {
        self.errors.load(Ordering::Relaxed)
    }

    pub fn age_secs(&self, now: KstTime) -> Option<i64> {
        self.current().map(|loaded| now.unix() - loaded.header.as_of)
    }

    pub fn poll(&self, dir: &Path) {
        let kind = self.kind;
        let Some(path) = newest_file(dir, kind, SNAPSHOT_EXTENSION) else { return };
        let Ok(meta) = std::fs::metadata(&path) else { return };
        let signature = Signature::of(path.clone(), &meta);
        {
            let seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
            if seen.as_ref() == Some(&signature) {
                return;
            }
        }
        match read_snapshot_checked::<B>(&path, kind) {
            Ok(loaded) => {
                *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = Some(signature);
                *self.current.write().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(loaded));
            }
            Err(SnapshotReadError::Format(reason)) => {
                *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = Some(signature);
                self.errors.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(path = %path.display(), %reason, "공용 자료 파일을 읽지 못해 이전 판을 둡니다");
            }
            Err(SnapshotReadError::Retryable(reason)) => {
                self.errors.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(path = %path.display(), %reason, "공용 자료 파일을 읽지 못해 이전 판을 둡니다");
            }
        }
    }
}

enum SnapshotReadError {
    Retryable(String),
    Format(String),
}

impl SnapshotReadError {
    fn into_message(self) -> String {
        match self {
            SnapshotReadError::Retryable(msg) | SnapshotReadError::Format(msg) => msg,
        }
    }
}

pub fn read_snapshot<B: DeserializeOwned>(path: &Path, kind: DataKind) -> Result<Loaded<B>, String> {
    read_snapshot_checked(path, kind).map_err(SnapshotReadError::into_message)
}

fn read_snapshot_checked<B: DeserializeOwned>(path: &Path, kind: DataKind) -> Result<Loaded<B>, SnapshotReadError> {
    let bytes = std::fs::read(path).map_err(|e| SnapshotReadError::Retryable(e.to_string()))?;
    let peek: HeaderOnly = serde_json::from_slice(&bytes).map_err(|e| SnapshotReadError::Format(e.to_string()))?;
    if peek.header.format_version != FORMAT_VERSION {
        return Err(SnapshotReadError::Format(format!("모르는 형식 버전 {}", peek.header.format_version)));
    }
    if peek.header.kind != kind {
        return Err(SnapshotReadError::Format("폴더와 자료 종류가 다릅니다".to_owned()));
    }
    let Envelope { header, body } = serde_json::from_slice(&bytes).map_err(|e| SnapshotReadError::Format(e.to_string()))?;
    Ok(Loaded { header, body })
}

#[cfg(test)]
mod tests {
    use domain::KstDate;

    use super::*;
    use crate::shared_data::format::{Header, ProbeBody, data_path};

    fn probe_snapshot_bytes(value: &str) -> Vec<u8> {
        let day = KstDate::new(2026, 11, 24).unwrap();
        let envelope = Envelope {
            header: Header::new(DataKind::Probe, day, 1_700_000_000, 1_700_000_000, Vec::new()),
            body: ProbeBody { value: value.to_owned() },
        };
        serde_json::to_vec(&envelope).unwrap()
    }

    #[test]
    fn poll_retries_same_file_after_read_failure() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempfile::tempdir().unwrap();
        let path = data_path(tmp.path(), DataKind::Probe, "20261124", SNAPSHOT_EXTENSION);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, probe_snapshot_bytes("ok")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();

        let board = Board::<ProbeBody>::new(DataKind::Probe);
        board.poll(tmp.path());
        assert_eq!(board.errors(), 1);
        assert!(board.current().is_none());

        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();

        board.poll(tmp.path());
        assert_eq!(board.current().expect("same-signature retry must load").body.value, "ok");
        assert_eq!(board.errors(), 1);
    }

    #[test]
    fn poll_records_broken_json_as_seen_without_repeating_errors() {
        let tmp = tempfile::tempdir().unwrap();
        let path = data_path(tmp.path(), DataKind::Probe, "20261124", SNAPSHOT_EXTENSION);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"{not json").unwrap();

        let board = Board::<ProbeBody>::new(DataKind::Probe);
        board.poll(tmp.path());
        board.poll(tmp.path());
        assert_eq!(board.errors(), 1);
        assert!(board.current().is_none());
    }

    #[test]
    fn poll_records_format_mismatch_as_seen_without_repeating_errors() {
        let tmp = tempfile::tempdir().unwrap();
        let path = data_path(tmp.path(), DataKind::Probe, "20261124", SNAPSHOT_EXTENSION);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let day = KstDate::new(2026, 11, 24).unwrap();
        let wrong_version = serde_json::json!({
            "header": {
                "formatVersion": FORMAT_VERSION + 1,
                "kind": "probe",
                "observationDate": day.yyyymmdd(),
                "asOf": 1_700_000_000,
                "writtenAt": 1_700_000_000,
                "sources": []
            },
            "body": { "value": "bad" }
        });
        std::fs::write(&path, serde_json::to_vec(&wrong_version).unwrap()).unwrap();

        let board = Board::<ProbeBody>::new(DataKind::Probe);
        board.poll(tmp.path());
        board.poll(tmp.path());
        assert_eq!(board.errors(), 1);
        assert!(board.current().is_none());
    }
}
