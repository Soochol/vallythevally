use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::UNIX_EPOCH;

use domain::{KstDate, StockCode};
use serde::{Deserialize, Serialize};

use super::format::file_identity;

pub const DAILY_MICRO_LIVE_FOLDER: &str = "daily-micro-live";
pub const MICRO_LIVE_FORMAT_VERSION: u32 = 1;

const FNV_OFFSET_BASIS: u64 = 0xcbf29ce484222325;
const FNV_PRIME: u64 = 0x100000001b3;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MicroLiveRow {
    pub program_net_won: i64,
    pub program_recv_ms: i64,
    pub whale_net_won: i64,
    pub vi_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MicroLiveSnapshot {
    pub format_version: u32,
    pub date: u32,
    pub key: String,
    pub updated_at_ms: i64,
    pub rows: BTreeMap<String, MicroLiveRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct MicroLiveVersion {
    pub date: u32,
    pub updated_at_ms: i64,
    pub fingerprint: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DailyMicroLive {
    pub version: MicroLiveVersion,
    pub rows: HashMap<StockCode, MicroLiveRow>,
}

pub fn daily_micro_live_dir(shared_dir: &Path, date: u32) -> PathBuf {
    shared_dir.join(DAILY_MICRO_LIVE_FOLDER).join(date.to_string())
}

pub fn daily_micro_live_path(shared_dir: &Path, date: u32, key: &str) -> PathBuf {
    daily_micro_live_dir(shared_dir, date).join(format!("{key}.json"))
}

pub fn kst_date_yyyymmdd(day: KstDate) -> u32 {
    day.year() as u32 * 10_000 + u32::from(day.month()) * 100 + u32::from(day.day())
}

pub fn write_micro_live(shared_dir: &Path, snapshot: &MicroLiveSnapshot) -> io::Result<PathBuf> {
    let path = daily_micro_live_path(shared_dir, snapshot.date, &snapshot.key);
    let folder = path.parent().expect("일별 라이브 미시 파일은 날짜 폴더 안에 있다");
    fs::create_dir_all(folder)?;
    let temporary = folder.join(format!(".{}.json.tmp-{}", snapshot.key, std::process::id()));
    let bytes = serde_json::to_vec(snapshot).map_err(io::Error::other)?;
    let write_outcome = (|| -> io::Result<()> {
        let mut file = File::create(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, &path)?;
        File::open(folder)?.sync_all()?;
        Ok(())
    })();
    if write_outcome.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    write_outcome?;
    Ok(path)
}

pub fn read_micro_live_file(path: &Path) -> io::Result<MicroLiveSnapshot> {
    let bytes = fs::read(path)?;
    let snapshot: MicroLiveSnapshot = serde_json::from_slice(&bytes).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    if snapshot.format_version != MICRO_LIVE_FORMAT_VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("모르는 일별 라이브 미시 형식 버전: {}", snapshot.format_version),
        ));
    }
    Ok(snapshot)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    name: String,
    len: u64,
    mtime_ns: i64,
    identity: u64,
}

#[derive(Default)]
struct CacheEntry {
    dir: PathBuf,
    date: u32,
    stamps: Vec<FileStamp>,
    loaded: Option<Arc<DailyMicroLive>>,
}

#[derive(Default)]
pub struct MicroLiveCache {
    entry: RwLock<Option<CacheEntry>>,
    reload_lock: Mutex<()>,
}

impl MicroLiveCache {
    pub fn load(&self, shared_dir: &Path, day: KstDate) -> Option<Arc<DailyMicroLive>> {
        let date = kst_date_yyyymmdd(day);
        let dir = daily_micro_live_dir(shared_dir, date);
        let fast_stamps = list_live_stamps(&dir);
        if let Some(cached) = self.cached_if_matching(&dir, date, &fast_stamps) {
            return cached;
        }
        let _reload = self.reload_lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let files = list_live_files(&dir);
        let stamps: Vec<FileStamp> = files.iter().map(|(stamp, _)| stamp.clone()).collect();
        if let Some(cached) = self.cached_if_matching(&dir, date, &stamps) {
            return cached;
        }
        let loaded = if files.is_empty() {
            None
        } else {
            let fingerprint = fingerprint_stamps(&stamps);
            merge_live_files(&files, date, fingerprint).map(Arc::new)
        };
        let mut guard = self.entry.write().unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(CacheEntry { dir, date, stamps, loaded: loaded.clone() });
        loaded
    }

    fn cached_if_matching(&self, dir: &Path, date: u32, stamps: &[FileStamp]) -> Option<Option<Arc<DailyMicroLive>>> {
        let guard = self.entry.read().unwrap_or_else(|poisoned| poisoned.into_inner());
        let cached = guard.as_ref()?;
        (cached.dir == dir && cached.date == date && cached.stamps == stamps).then(|| cached.loaded.clone())
    }
}

pub struct DailyMicroStamp {
    fingerprint: AtomicU64,
}

impl Default for DailyMicroStamp {
    fn default() -> Self {
        Self::new()
    }
}

impl DailyMicroStamp {
    pub fn new() -> Self {
        Self { fingerprint: AtomicU64::new(0) }
    }

    pub fn current(&self) -> u64 {
        self.fingerprint.load(Ordering::Acquire)
    }

    pub fn poll(&self, shared_dir: &Path) -> u64 {
        let next = daily_micro_dir_fingerprint(shared_dir);
        self.fingerprint.store(next, Ordering::Release);
        next
    }
}

pub fn daily_micro_dir_fingerprint(shared_dir: &Path) -> u64 {
    let dir = super::daily_micro_dir(shared_dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return 0;
    };
    let mut stamps = Vec::new();
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else { continue };
        let Some(stem) = name.strip_suffix(".parquet") else { continue };
        if stem.len() != 8 || !stem.bytes().all(|byte| byte.is_ascii_digit()) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_nanos().min(i64::MAX as u128) as i64);
        stamps.push(FileStamp { name: name.to_owned(), len: meta.len(), mtime_ns, identity: file_identity(&meta) });
    }
    if stamps.is_empty() {
        return 0;
    }
    stamps.sort_unstable_by(|a, b| a.name.cmp(&b.name));
    fingerprint_stamps(&stamps)
}

fn list_live_stamps(dir: &Path) -> Vec<FileStamp> {
    list_live_files(dir).into_iter().map(|(stamp, _)| stamp).collect()
}

fn list_live_files(dir: &Path) -> Vec<(FileStamp, PathBuf)> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else { continue };
        if name.starts_with('.') || !name.ends_with(".json") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_nanos().min(i64::MAX as u128) as i64);
        files.push((
            FileStamp { name: name.to_owned(), len: meta.len(), mtime_ns, identity: file_identity(&meta) },
            entry.path(),
        ));
    }
    files.sort_unstable_by(|a, b| a.0.name.cmp(&b.0.name));
    files
}

fn fingerprint_stamps(stamps: &[FileStamp]) -> u64 {
    let mut hash = FNV_OFFSET_BASIS;
    let mut mix = |bytes: &[u8]| {
        for &byte in bytes {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(FNV_PRIME);
        }
    };
    for stamp in stamps {
        mix(stamp.name.as_bytes());
        mix(&[0xff]);
        mix(&stamp.len.to_le_bytes());
        mix(&stamp.mtime_ns.to_le_bytes());
        mix(&stamp.identity.to_le_bytes());
    }
    hash
}

fn merge_live_files(files: &[(FileStamp, PathBuf)], expected_date: u32, fingerprint: u64) -> Option<DailyMicroLive> {
    let mut rows: HashMap<StockCode, MicroLiveRow> = HashMap::new();
    let mut updated_at_ms = i64::MIN;
    let mut any_valid = false;
    for (_, path) in files {
        let snapshot = match read_micro_live_file(path) {
            Ok(snapshot) => snapshot,
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "일별 라이브 미시 스냅샷을 읽지 못해 건너뜁니다");
                continue;
            }
        };
        if snapshot.date != expected_date {
            tracing::warn!(path = %path.display(), expected = expected_date, actual = snapshot.date, "일별 라이브 미시 스냅샷 날짜가 달라 건너뜁니다");
            continue;
        }
        any_valid = true;
        updated_at_ms = updated_at_ms.max(snapshot.updated_at_ms);
        for (symbol, incoming) in snapshot.rows {
            let Ok(code) = StockCode::parse(&symbol) else { continue };
            rows.entry(code)
                .and_modify(|existing| {
                    if incoming.program_recv_ms > existing.program_recv_ms {
                        existing.program_net_won = incoming.program_net_won;
                        existing.program_recv_ms = incoming.program_recv_ms;
                    }
                    existing.whale_net_won = existing.whale_net_won.saturating_add(incoming.whale_net_won);
                    existing.vi_count = existing.vi_count.saturating_add(incoming.vi_count);
                })
                .or_insert(incoming);
        }
    }
    if !any_valid || rows.is_empty() {
        return None;
    }
    Some(DailyMicroLive {
        version: MicroLiveVersion { date: expected_date, updated_at_ms, fingerprint },
        rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    #[test]
    fn merges_multiple_key_snapshots_validates_date_and_skips_corrupt_files() {
        let tmp = tempfile::tempdir().unwrap();
        let today = day(2026, 11, 9);
        let date = kst_date_yyyymmdd(today);
        write_micro_live(
            tmp.path(),
            &MicroLiveSnapshot {
                format_version: MICRO_LIVE_FORMAT_VERSION,
                date,
                key: "k1".into(),
                updated_at_ms: 1_794_186_000_000,
                rows: BTreeMap::from([
                    ("005930".into(), MicroLiveRow { program_net_won: 500_000_000, program_recv_ms: 100, whale_net_won: 200_000_000, vi_count: 1 }),
                    ("000660".into(), MicroLiveRow { program_net_won: -300_000_000, program_recv_ms: 200, whale_net_won: -100_000_000, vi_count: 0 }),
                ]),
            },
        )
        .unwrap();
        write_micro_live(
            tmp.path(),
            &MicroLiveSnapshot {
                format_version: MICRO_LIVE_FORMAT_VERSION,
                date,
                key: "k2".into(),
                updated_at_ms: 1_794_186_005_000,
                rows: BTreeMap::from([
                    ("005930".into(), MicroLiveRow { program_net_won: 750_000_000, program_recv_ms: 300, whale_net_won: 150_000_000, vi_count: 2 }),
                    ("035420".into(), MicroLiveRow { program_net_won: 0, program_recv_ms: 250, whale_net_won: 0, vi_count: 0 }),
                ]),
            },
        )
        .unwrap();
        fs::write(daily_micro_live_path(tmp.path(), date, "broken"), b"{not json").unwrap();
        fs::write(
            daily_micro_live_path(tmp.path(), date, "wrong_date"),
            serde_json::to_vec(&MicroLiveSnapshot {
                format_version: MICRO_LIVE_FORMAT_VERSION,
                date: 20_261_108,
                key: "wrong_date".into(),
                updated_at_ms: 1_794_186_999_000,
                rows: BTreeMap::from([(
                    "005930".into(),
                    MicroLiveRow { program_net_won: 999_000_000_000, program_recv_ms: 999, whale_net_won: 0, vi_count: 9 },
                )]),
            })
            .unwrap(),
        )
        .unwrap();

        let cache = MicroLiveCache::default();
        let loaded = cache.load(tmp.path(), today).unwrap();
        assert_eq!(loaded.version.date, date);
        assert_eq!(loaded.version.updated_at_ms, 1_794_186_005_000);
        let samsung = loaded.rows.get(&StockCode::parse("005930").unwrap()).unwrap();
        assert_eq!(samsung.program_net_won, 750_000_000);
        assert_eq!(samsung.whale_net_won, 350_000_000);
        assert_eq!(samsung.vi_count, 3);
        let naver = loaded.rows.get(&StockCode::parse("035420").unwrap()).unwrap();
        assert_eq!(naver.program_net_won, 0);

        let cached = cache.load(tmp.path(), today).unwrap();
        assert!(Arc::ptr_eq(&loaded, &cached));

        assert!(cache.load(tmp.path(), day(2026, 11, 10)).is_none());
    }

    #[test]
    fn concurrent_loads_across_updates_converge_to_latest_snapshot() {
        let tmp = tempfile::tempdir().unwrap();
        let today = day(2026, 11, 9);
        let date = kst_date_yyyymmdd(today);
        let cache = Arc::new(MicroLiveCache::default());

        let write_version = |seq: i64| {
            write_micro_live(
                tmp.path(),
                &MicroLiveSnapshot {
                    format_version: MICRO_LIVE_FORMAT_VERSION,
                    date,
                    key: "k1".into(),
                    updated_at_ms: 1_794_186_000_000 + seq * 1_000,
                    rows: BTreeMap::from([(
                        "005930".into(),
                        MicroLiveRow {
                            program_net_won: seq * 100_000_000,
                            program_recv_ms: 1_794_186_000_000 + seq * 1_000,
                            whale_net_won: seq * 10_000_000,
                            vi_count: seq as u32,
                        },
                    )]),
                },
            )
            .unwrap();
        };

        write_version(1);
        assert_eq!(cache.load(tmp.path(), today).unwrap().rows[&StockCode::parse("005930").unwrap()].program_net_won, 100_000_000);

        std::thread::scope(|scope| {
            let shared_dir = tmp.path();
            for _ in 0..4 {
                let cache = cache.clone();
                scope.spawn(move || {
                    for _ in 0..40 {
                        let _ = cache.load(shared_dir, today);
                    }
                });
            }
            for seq in 2..=20 {
                write_version(seq);
            }
        });

        let final_loaded = cache.load(tmp.path(), today).unwrap();
        let row = final_loaded.rows[&StockCode::parse("005930").unwrap()];
        assert_eq!(row.program_net_won, 2_000_000_000);
        assert_eq!(row.whale_net_won, 200_000_000);
        assert_eq!(row.vi_count, 20);
    }
}
