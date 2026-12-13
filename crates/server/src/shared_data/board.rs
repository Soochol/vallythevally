use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::SystemTime;

use domain::KstTime;
use serde::de::DeserializeOwned;

use super::format::{DataKind, Envelope, FORMAT_VERSION, Header, HeaderOnly, Loaded, SNAPSHOT_EXTENSION, newest_file};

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

fn parse_json_slice<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, serde_json::Error> {
    #[cfg(test)]
    tests::record_json_parse();
    serde_json::from_slice(bytes)
}

fn read_snapshot_checked<B: DeserializeOwned>(path: &Path, kind: DataKind) -> Result<Loaded<B>, SnapshotReadError> {
    let bytes = std::fs::read(path).map_err(|e| SnapshotReadError::Retryable(e.to_string()))?;
    match parse_json_slice::<Envelope<B>>(&bytes) {
        Ok(Envelope { header, body }) => {
            check_snapshot_header(&header, kind)?;
            Ok(Loaded { header, body })
        }
        Err(err) => {
            if let Ok(peek) = parse_json_slice::<HeaderOnly>(&bytes) {
                check_snapshot_header(&peek.header, kind)?;
            }
            Err(SnapshotReadError::Format(err.to_string()))
        }
    }
}

fn check_snapshot_header(header: &Header, kind: DataKind) -> Result<(), SnapshotReadError> {
    if header.format_version != FORMAT_VERSION {
        return Err(SnapshotReadError::Format(format!("모르는 형식 버전 {}", header.format_version)));
    }
    if header.kind != kind {
        return Err(SnapshotReadError::Format("폴더와 자료 종류가 다릅니다".to_owned()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use domain::KstDate;

    use super::*;
    use crate::shared_data::format::{Header, ProbeBody, data_path};
    use crate::shared_data::snapshot::{SnapshotBody, SnapshotRow};

    thread_local! {
        static JSON_PARSES: Cell<usize> = const { Cell::new(0) };
    }

    pub(super) fn record_json_parse() {
        JSON_PARSES.with(|count| count.set(count.get() + 1));
    }

    fn json_parses() -> usize {
        JSON_PARSES.with(Cell::get)
    }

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

    #[test]
    fn read_snapshot_parses_json_once() {
        let tmp = tempfile::tempdir().unwrap();
        let path = data_path(tmp.path(), DataKind::Probe, "20261124", SNAPSHOT_EXTENSION);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, probe_snapshot_bytes("once")).unwrap();

        let before = json_parses();
        let loaded = read_snapshot::<ProbeBody>(&path, DataKind::Probe).unwrap();
        let parses = json_parses() - before;
        assert_eq!(loaded.body.value, "once");
        assert_eq!(parses, 1);
    }

    #[test]
    #[ignore]
    fn bench_read_snapshot_2700_stocks() {
        let tmp = tempfile::tempdir().unwrap();
        let path = data_path(tmp.path(), DataKind::SnapshotKrx, "20261124", SNAPSHOT_EXTENSION);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let day = KstDate::new(2026, 11, 24).unwrap();
        let stocks: Vec<SnapshotRow> = (0..2700)
            .map(|i| SnapshotRow {
                code: format!("{i:06}"),
                day: "20261124".to_owned(),
                current_won: 70_000 + (i as u64),
                base_won: 69_000,
                open_won: 69_500,
                high_won: 71_000,
                low_won: 69_000,
                volume: 100_000 + (i as u64),
                traded_million_won: 7_000 + (i as u64),
                traded_at: Some(1_700_000_000),
            })
            .collect();
        let envelope = Envelope {
            header: Header::new(DataKind::SnapshotKrx, day, 1_700_000_000, 1_700_000_000, Vec::new()),
            body: SnapshotBody { closing: false, requested: 2700, missing: 0, stocks, indices: Vec::new() },
        };
        std::fs::write(&path, serde_json::to_vec(&envelope).unwrap()).unwrap();
        let before = json_parses();
        let started = std::time::Instant::now();
        for _ in 0..50 {
            let loaded = read_snapshot::<SnapshotBody>(&path, DataKind::SnapshotKrx).unwrap();
            assert_eq!(loaded.body.stocks.len(), 2700);
        }
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        let parses = json_parses() - before;
        println!("board_read_snapshot_50x2700: parses={parses} ({:.1}/call) elapsed_ms={elapsed_ms:.2}", parses as f64 / 50.0);
    }
}
