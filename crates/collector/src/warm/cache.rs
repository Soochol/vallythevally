use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

use server::collected_store::manifest::{DayManifest, MANIFEST_FILE_NAME};
use server::collected_store::r2::{OBJECT_PREFIX, R2Bucket, sha256_hex};
use server::collected_store::remote::{CACHE_FILE_NAME, CACHE_MARK_FILE_NAME, cache_file_bytes, is_cache_root, let_other_users_read};
use server::collected_store::warm::{WARM_ROOT_MARK_FILE_NAME, days_in, pointer_bytes, pointer_path, warm_root};

use crate::finalize::{COMPLETE_FILE_NAME, VERIFY_FILE_NAME, store_dir};
use crate::fs_util::{ArchiveLock, remove_path_if_exists, sync_dir, sync_tree, write_atomically};

pub const DEFAULT_CAPACITY_GB: u64 = 50;
const EVICTION_GRACE: Duration = Duration::from_secs(10 * 60);
const TEMPORARY_SUFFIX: &str = ".tmp";
#[derive(Debug, Default)]
pub struct CacheReport {
    pub added: Vec<u32>,
    pub failed: Vec<(u32, String)>,
    pub evicted_files: usize,
    pub held_bytes: u64,
}

struct CacheRoot {
    path: PathBuf,
}

struct CachedFile {
    path: PathBuf,
    bytes: u64,
    used: SystemTime,
}

impl CacheRoot {
    fn open(data_dir: &Path, path: &Path) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(refused(format!("캐시 뿌리는 절대 경로여야 합니다: {}", path.display())));
        }
        let mark = path.join(CACHE_MARK_FILE_NAME);
        if !fs::metadata(&mark).is_ok_and(|metadata| metadata.is_file()) {
            return Err(refused(format!("표식 파일 {}이 없어 캐시로 쓰지 않습니다", mark.display())));
        }
        let path = fs::canonicalize(path)?;
        if path.join(WARM_ROOT_MARK_FILE_NAME).exists() {
            return Err(refused(format!("{}는 보관 뿌리입니다. 캐시는 파일을 지우므로 다른 폴더를 씁니다", path.display())));
        }
        if !path.join(CACHE_FILE_NAME).exists() && !days_in(&path)?.is_empty() {
            return Err(refused(format!("{}에 이미 날짜 폴더가 있어 캐시로 쓰지 않습니다. 빈 폴더를 씁니다", path.display())));
        }
        fs::create_dir_all(data_dir)?;
        let data_dir = fs::canonicalize(data_dir)?;
        if path.starts_with(&data_dir) || data_dir.starts_with(&path) {
            return Err(refused(format!("캐시 뿌리 {}와 데이터 폴더 {}는 서로 안에 있으면 안 됩니다", path.display(), data_dir.display())));
        }
        if let Some(previous) = warm_root(&data_dir).filter(|previous| *previous != path && !is_cache_root(previous)) {
            return Err(refused(format!("데이터 폴더가 보관 뿌리 {}를 쓰고 있어 캐시로 바꾸지 않습니다", previous.display())));
        }
        Ok(Self { path })
    }
}

pub async fn sync_cache(data_dir: &Path, cache: &Path, r2_config: &Path, bucket: &R2Bucket, capacity_bytes: u64) -> io::Result<CacheReport> {
    let root = CacheRoot::open(data_dir, cache)?;
    let store = root.path.join("store");
    let _lock = ArchiveLock::acquire(&store)?;
    let r2_config = fs::canonicalize(r2_config)?;
    if root.path.to_str().is_none() || r2_config.to_str().is_none() {
        return Err(refused("캐시 뿌리와 R2 설정 파일 경로는 UTF-8이어야 합니다".to_string()));
    }
    write_if_changed(&root.path.join(CACHE_FILE_NAME), &cache_file_bytes(&r2_config))?;
    write_if_changed(&pointer_path(data_dir), &pointer_bytes(&root.path))?;
    let mut report = CacheReport::default();
    let held = days_in(&root.path)?;
    for date in uploaded_days(bucket).await? {
        if held.contains(&date.to_string()) {
            continue;
        }
        match add_day(&root, bucket, date).await {
            Ok(true) => report.added.push(date),
            Ok(false) => {}
            Err(error) => report.failed.push((date, error.to_string())),
        }
    }
    evict(&root, capacity_bytes, &mut report)?;
    Ok(report)
}

async fn uploaded_days(bucket: &R2Bucket) -> io::Result<BTreeSet<u32>> {
    let prefix = format!("{OBJECT_PREFIX}/");
    let folders = bucket.folders_under(&prefix).await.map_err(io::Error::other)?;
    Ok(folders
        .iter()
        .filter_map(|folder| folder.strip_prefix(&prefix)?.strip_suffix('/'))
        .filter(|day| domain::KstDate::parse_yyyymmdd(day).is_some())
        .filter_map(|day| day.parse().ok())
        .collect())
}

async fn add_day(root: &CacheRoot, bucket: &R2Bucket, date: u32) -> io::Result<bool> {
    let manifest_key = R2Bucket::object_key(date, MANIFEST_FILE_NAME);
    let Some(manifest_bytes) = bucket.download(&manifest_key).await.map_err(io::Error::other)? else { return Ok(false) };
    let store = root.path.join("store");
    let temporary = store.join(format!("{date}{TEMPORARY_SUFFIX}"));
    remove_path_if_exists(&temporary)?;
    fs::create_dir_all(&temporary)?;
    fs::write(temporary.join(MANIFEST_FILE_NAME), &manifest_bytes)?;
    let manifest = DayManifest::read(&temporary)?;
    let stays_inside = |path: &str| Path::new(path).components().all(|part| matches!(part, Component::Normal(_)));
    if manifest.date != date
        || !manifest.files.iter().any(|entry| entry.path == COMPLETE_FILE_NAME)
        || !manifest.files.iter().all(|entry| stays_inside(&entry.path))
    {
        return Err(refused(format!("R2의 {date} 목록이 그날의 봉인일 목록이 아닙니다")));
    }
    for entry in manifest.files.iter().filter(|entry| [COMPLETE_FILE_NAME, VERIFY_FILE_NAME].contains(&entry.path.as_str())) {
        let key = R2Bucket::object_key(date, &entry.path);
        let bytes = bucket.download(&key).await.map_err(io::Error::other)?;
        let bytes = bytes.filter(|bytes| bytes.len() as u64 == entry.bytes && sha256_hex(bytes) == entry.sha256);
        let bytes = bytes.ok_or_else(|| refused(format!("R2의 {key}가 없거나 목록과 다릅니다")))?;
        fs::write(temporary.join(&entry.path), bytes)?;
    }
    sync_tree(&temporary)?;
    fs::rename(&temporary, store_dir(&root.path, date))?;
    sync_dir(&store)?;
    Ok(true)
}

fn evict(root: &CacheRoot, capacity_bytes: u64, report: &mut CacheReport) -> io::Result<()> {
    let mut files = Vec::new();
    for date in days_in(&root.path)? {
        let day_dir = root.path.join("store").join(date);
        for entry in DayManifest::read(&day_dir)?.files {
            if !entry.path.ends_with(".parquet") {
                continue;
            }
            let path = day_dir.join(&entry.path);
            match fs::metadata(&path) {
                Ok(metadata) => files.push(CachedFile { path, bytes: metadata.len(), used: metadata.accessed()? }),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
    }
    report.held_bytes = files.iter().map(|file| file.bytes).sum();
    files.sort_by_key(|file| file.used);
    let now = SystemTime::now();
    for file in files {
        let recently_used = now.duration_since(file.used).map_or(true, |idle| idle < EVICTION_GRACE);
        if report.held_bytes <= capacity_bytes || recently_used {
            break;
        }
        if fs::metadata(&file.path)?.accessed()? != file.used {
            continue;
        }
        fs::remove_file(&file.path)?;
        report.held_bytes -= file.bytes;
        report.evicted_files += 1;
    }
    Ok(())
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if fs::read(path).ok().as_deref() != Some(bytes) {
        write_atomically(path, bytes)?;
    }
    let_other_users_read(path)
}

fn refused(message: String) -> io::Error {
    io::Error::other(message)
}
