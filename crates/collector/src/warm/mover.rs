use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use server::collected_store::manifest::{DayManifest, MANIFEST_FILE_NAME, day_files};
use server::collected_store::remote::is_cache_root;
use server::collected_store::warm::{WARM_ROOT_MARK_FILE_NAME, days_in, pointer_bytes, pointer_path, warm_root};

use super::hold_day_placement;
use crate::finalize::{check_manifest, list_complete_days, require_sealed, store_dir};
use crate::fs_util::{ArchiveLock, remove_path_if_exists, sync_dir, sync_tree, write_atomically};

pub const DEFAULT_KEEP_DAYS: usize = 30;
const TEMPORARY_SUFFIX: &str = ".tmp";
const MOVED_SUFFIX: &str = ".moved-";
const DIFFERENCE_EXAMPLES: usize = 3;

#[derive(Debug, Default)]
pub struct MoveReport {
    pub moved: Vec<u32>,
    pub cleaned: Vec<u32>,
    pub failed: Vec<(u32, String)>,
}

struct WarmRoot {
    path: PathBuf,
}

struct VerifiedWarmCopy {
    local_dir: PathBuf,
    manifest: DayManifest,
}

impl WarmRoot {
    fn open(data_dir: &Path, path: &Path) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(refused(format!("보관 뿌리는 절대 경로여야 합니다: {}", path.display())));
        }
        require_mark(path)?;
        let path = fs::canonicalize(path)?;
        if is_cache_root(&path) {
            return Err(refused(format!("{}는 R2 캐시입니다. 파일이 지워지는 곳으로는 옮기지 않습니다", path.display())));
        }
        if path.to_str().is_none() {
            return Err(refused(format!("보관 뿌리 경로는 UTF-8이어야 합니다: {}", path.display())));
        }
        let data_dir = fs::canonicalize(data_dir)?;
        if path.starts_with(&data_dir) || data_dir.starts_with(&path) {
            return Err(refused(format!("보관 뿌리 {}와 데이터 폴더 {}는 서로 안에 있으면 안 됩니다", path.display(), data_dir.display())));
        }
        Ok(Self { path })
    }

    fn day_dir(&self, date: u32) -> PathBuf {
        store_dir(&self.path, date)
    }
}

impl VerifiedWarmCopy {
    fn of(root: &WarmRoot, date: u32, local_dir: PathBuf, expected: Option<DayManifest>) -> io::Result<Self> {
        let warm_dir = root.day_dir(date);
        if same_directory(&warm_dir, &local_dir)? {
            return Err(refused(format!("{}와 {}가 같은 폴더입니다", warm_dir.display(), local_dir.display())));
        }
        evict_from_page_cache(&warm_dir)?;
        require_matching(&warm_dir, date)?;
        let manifest = DayManifest::read(&warm_dir)?;
        if expected.is_some_and(|expected| expected != manifest) {
            return Err(refused(format!("{}의 목록이 SSD의 목록과 다릅니다", warm_dir.display())));
        }
        Ok(Self { local_dir, manifest })
    }
}

pub fn move_sealed_days(data_dir: &Path, warm: &Path, keep_days: usize) -> io::Result<MoveReport> {
    let root = WarmRoot::open(data_dir, warm)?;
    let warm_store = root.path.join("store");
    let _lock = ArchiveLock::acquire(&warm_store)?;
    sync_dir(&root.path)?;
    announce(data_dir, &root)?;
    let mut report = MoveReport::default();
    for (date, leftover) in interrupted_removals(data_dir)? {
        match remove_leftover(&root, date, leftover) {
            Ok(()) => report.cleaned.push(date),
            Err(error) => report.failed.push((date, error.to_string())),
        }
    }
    let local_days = list_complete_days(data_dir)?;
    let older = local_days.len().saturating_sub(keep_days);
    for &date in &local_days[..older] {
        match hold_day_placement(data_dir).and_then(|_placement| move_day(data_dir, &root, date)) {
            Ok(()) => report.moved.push(date),
            Err(error) => report.failed.push((date, error.to_string())),
        }
    }
    Ok(report)
}

fn move_day(data_dir: &Path, root: &WarmRoot, date: u32) -> io::Result<()> {
    let local_dir = store_dir(data_dir, date);
    require_sealed(data_dir, date)?;
    if !local_dir.join(MANIFEST_FILE_NAME).is_file() {
        return Err(refused(format!("목록({MANIFEST_FILE_NAME})이 없습니다. collector warm manifest를 먼저 돌립니다")));
    }
    require_matching(&local_dir, date)?;
    let manifest = DayManifest::read(&local_dir)?;
    let warm_dir = root.day_dir(date);
    if !warm_dir.try_exists()? {
        publish_copy(&local_dir, &warm_dir, date, &manifest)?;
    }
    remove_local(VerifiedWarmCopy::of(root, date, local_dir, Some(manifest))?)
}

fn publish_copy(local_dir: &Path, warm_dir: &Path, date: u32, manifest: &DayManifest) -> io::Result<()> {
    let warm_store = warm_dir.parent().expect("보관 날짜 폴더에는 부모가 있다");
    let temporary = warm_store.join(format!("{date}{TEMPORARY_SUFFIX}"));
    remove_path_if_exists(&temporary)?;
    fs::create_dir_all(&temporary)?;
    let listed = manifest.files.iter().map(|entry| entry.path.as_str());
    for relative in listed.chain([MANIFEST_FILE_NAME]) {
        let target = temporary.join(relative);
        fs::create_dir_all(target.parent().expect("복사할 파일에는 폴더가 있다"))?;
        fs::copy(local_dir.join(relative), &target)?;
    }
    sync_tree(&temporary)?;
    evict_from_page_cache(&temporary)?;
    require_matching(&temporary, date)?;
    fs::rename(&temporary, warm_dir)?;
    sync_dir(warm_store)
}

fn remove_local(copy: VerifiedWarmCopy) -> io::Result<()> {
    remove_listed_day(&copy.local_dir, &copy.manifest)
}

pub(super) fn remove_listed_day(local_dir: &Path, manifest: &DayManifest) -> io::Result<()> {
    let names: Vec<String> = day_files(local_dir)?.into_iter().map(|(name, _)| name).collect();
    if DayManifest::read(local_dir)? != *manifest || !names.iter().eq(manifest.files.iter().map(|entry| &entry.path)) {
        return Err(refused(format!("{}가 대조 뒤에 바뀌어 지우지 않습니다", local_dir.display())));
    }
    let store = local_dir.parent().expect("로컬 날짜 폴더에는 부모가 있다").to_path_buf();
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_millis());
    let mut doomed = local_dir.to_path_buf().into_os_string();
    doomed.push(format!("{MOVED_SUFFIX}{stamp}"));
    fs::rename(local_dir, &doomed)?;
    sync_dir(&store)?;
    fs::remove_dir_all(&doomed)?;
    sync_dir(&store)
}

fn remove_leftover(root: &WarmRoot, date: u32, leftover: PathBuf) -> io::Result<()> {
    let expected = match DayManifest::read(&leftover) {
        Ok(manifest) => Some(manifest),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    let copy = VerifiedWarmCopy::of(root, date, leftover, expected)?;
    fs::remove_dir_all(&copy.local_dir)?;
    sync_dir(copy.local_dir.parent().expect("남은 폴더에는 부모가 있다"))
}

pub(super) fn interrupted_removals(data_dir: &Path) -> io::Result<Vec<(u32, PathBuf)>> {
    let entries = match fs::read_dir(data_dir.join("store")) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut leftovers = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some((date, _)) = name.to_str().and_then(|name| name.split_once(MOVED_SUFFIX)) else { continue };
        let Ok(date) = date.parse::<u32>() else { continue };
        if entry.file_type()?.is_dir() {
            leftovers.push((date, entry.path()));
        }
    }
    leftovers.sort();
    Ok(leftovers)
}

fn announce(data_dir: &Path, root: &WarmRoot) -> io::Result<()> {
    if let Some(cache) = warm_root(data_dir).filter(|previous| is_cache_root(previous)) {
        return Err(refused(format!("데이터 폴더가 R2 캐시 {}를 쓰고 있어 보관 뿌리로 바꾸지 않습니다", cache.display())));
    }
    if let Some(previous) = warm_root(data_dir).filter(|previous| *previous != root.path) {
        require_mark(&previous)?;
        let held = days_in(&root.path)?;
        let local = days_in(data_dir)?;
        let stranded = days_in(&previous)?.into_iter().filter(|day| !held.contains(day) && !local.contains(day)).count();
        if stranded > 0 {
            return Err(refused(format!(
                "앞 보관 뿌리 {}에만 있는 날이 {stranded}일입니다. 새 보관 뿌리로 복사한 뒤 다시 돌립니다",
                previous.display()
            )));
        }
    }
    let path = pointer_path(data_dir);
    let bytes = pointer_bytes(&root.path);
    if fs::read(&path).ok().as_deref() == Some(bytes.as_slice()) {
        return Ok(());
    }
    write_atomically(&path, &bytes)
}

fn require_mark(root: &Path) -> io::Result<()> {
    let mark = root.join(WARM_ROOT_MARK_FILE_NAME);
    if fs::metadata(&mark).is_ok_and(|metadata| metadata.is_file()) {
        return Ok(());
    }
    Err(refused(format!("표식 파일 {}이 없어 옮기지 않습니다. 디스크가 마운트됐는지 봅니다", mark.display())))
}

pub(super) fn require_matching(day_dir: &Path, date: u32) -> io::Result<()> {
    let differences = check_manifest(day_dir, date)?;
    if differences.is_empty() {
        return Ok(());
    }
    let examples: Vec<String> = differences.iter().take(DIFFERENCE_EXAMPLES).map(ToString::to_string).collect();
    Err(refused(format!("{}가 목록과 {}곳 다릅니다: {}", day_dir.display(), differences.len(), examples.join(", "))))
}

#[cfg(unix)]
fn same_directory(first: &Path, second: &Path) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    let (first, second) = (fs::metadata(first)?, fs::metadata(second)?);
    Ok(first.dev() == second.dev() && first.ino() == second.ino())
}

#[cfg(not(unix))]
fn same_directory(first: &Path, second: &Path) -> io::Result<bool> {
    Ok(fs::canonicalize(first)? == fs::canonicalize(second)?)
}

fn evict_from_page_cache(day_dir: &Path) -> io::Result<()> {
    for (_, path) in day_files(day_dir)? {
        let file = File::open(path)?;
        file.sync_all()?;
        #[cfg(target_os = "linux")]
        rustix::fs::fadvise(&file, 0, None, rustix::fs::Advice::DontNeed)?;
    }
    Ok(())
}

fn refused(message: String) -> io::Error {
    io::Error::other(message)
}
