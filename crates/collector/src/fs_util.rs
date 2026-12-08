use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use tempfile::NamedTempFile;

const LOCK_FILE: &str = ".lock";
const PLACEMENT_LOCK_FOLDER: &str = "placement";

pub struct ArchiveLock {
    _file: File,
}

impl ArchiveLock {
    pub fn acquire(root: &Path) -> io::Result<Self> {
        fs::create_dir_all(root)?;
        let file = OpenOptions::new().create(true).truncate(false).read(true).write(true).open(root.join(LOCK_FILE))?;
        #[cfg(unix)]
        rustix::fs::flock(&file, rustix::fs::FlockOperation::LockExclusive).map_err(io::Error::from)?;
        Ok(Self { _file: file })
    }
}

pub fn day_placement_lock_folder(data_dir: &Path) -> PathBuf {
    data_dir.join("store").join(PLACEMENT_LOCK_FOLDER)
}

pub fn hold_day_placement(data_dir: &Path) -> io::Result<ArchiveLock> {
    ArchiveLock::acquire(&day_placement_lock_folder(data_dir))
}

pub fn sync_dir(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}

pub fn sync_tree(root: &Path) -> io::Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            sync_tree(&path)?;
        } else if file_type.is_file() {
            File::open(&path)?.sync_all()?;
        }
    }
    sync_dir(root)
}

pub fn write_atomically(path: &Path, bytes: &[u8]) -> io::Result<()> {
    fs::create_dir_all(path.parent().expect("쓰는 경로에는 폴더가 있다"))?;
    write_atomically_in_existing_folder(path, bytes)
}

pub fn write_atomically_in_existing_folder(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let folder = path.parent().expect("쓰는 경로에는 폴더가 있다");
    let mut temporary = NamedTempFile::new_in(folder)?;
    temporary.write_all(bytes)?;
    temporary.flush()?;
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|failure| failure.error)?;
    sync_dir(folder)
}

pub fn swap_directory(temporary: &Path, published: &Path, replaced_prefix: &str) -> io::Result<()> {
    sync_tree(temporary)?;
    let parent = published.parent().expect("게시할 폴더에는 부모가 있다");
    match fs::symlink_metadata(published) {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            fs::rename(temporary, published)?;
            return sync_dir(parent);
        }
        Err(error) => return Err(error),
    }

    #[cfg(target_os = "linux")]
    match rustix::fs::renameat_with(
        rustix::fs::CWD,
        temporary,
        rustix::fs::CWD,
        published,
        rustix::fs::RenameFlags::EXCHANGE,
    ) {
        Ok(()) => {
            sync_dir(parent)?;
            let _ = remove_path_if_exists(temporary);
            return sync_dir(parent);
        }
        Err(rustix::io::Errno::NOSYS | rustix::io::Errno::OPNOTSUPP | rustix::io::Errno::INVAL) => {}
        Err(errno) => return Err(io::Error::from(errno)),
    }

    swap_directory_fallback(temporary, published, parent, replaced_prefix, remove_path_if_exists)
}

fn swap_directory_fallback(
    temporary: &Path,
    published: &Path,
    parent: &Path,
    replaced_prefix: &str,
    cleanup_replaced: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_millis());
    let replaced = parent.join(format!("{replaced_prefix}{stamp}"));
    fs::rename(published, &replaced)?;
    if let Err(error) = fs::rename(temporary, published) {
        let _ = fs::rename(&replaced, published);
        return Err(error);
    }
    sync_dir(parent)?;
    if let Err(error) = cleanup_replaced(&replaced) {
        tracing::warn!(path = %replaced.display(), %error, "교체된 이전 폴더 정리에 실패했습니다");
    }
    sync_dir(parent)
}

struct ReplacedDir {
    stamp: Option<u128>,
    name: String,
    path: PathBuf,
}

fn is_ready_temp_dir(temporary: &Path, ready_marker: Option<&str>) -> bool {
    let Some(marker) = ready_marker else { return false };
    let Ok(dir_meta) = fs::symlink_metadata(temporary) else { return false };
    if !dir_meta.file_type().is_dir() {
        return false;
    }
    fs::symlink_metadata(temporary.join(marker)).is_ok_and(|meta| meta.file_type().is_file())
}

pub fn recover_interrupted_dir_swap(parent: &Path, base_name: &str, replaced_suffix: &str, ready_marker: Option<&str>) -> io::Result<()> {
    recover_interrupted_dir_swaps_matching(parent, replaced_suffix, ready_marker, Some(base_name))
}

pub fn recover_interrupted_dir_swaps(parent: &Path, replaced_suffix: &str, ready_marker: Option<&str>) -> io::Result<()> {
    recover_interrupted_dir_swaps_matching(parent, replaced_suffix, ready_marker, None)
}

fn recover_interrupted_dir_swaps_matching(
    parent: &Path,
    replaced_suffix: &str,
    ready_marker: Option<&str>,
    only_base_name: Option<&str>,
) -> io::Result<()> {
    let entries = match fs::read_dir(parent) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let mut grouped: BTreeMap<String, Vec<ReplacedDir>> = BTreeMap::new();
    for entry in entries {
        let entry = entry?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else { continue };
        let Some((base_name, suffix)) = name.split_once(replaced_suffix) else { continue };
        if base_name.is_empty() || only_base_name.is_some_and(|wanted| wanted != base_name) {
            continue;
        }
        if !entry.file_type()?.is_dir() {
            tracing::warn!(
                path = %entry.path().display(),
                base_name,
                "교체 백업 후보가 폴더가 아니어서 복구 대상에서 건너뜁니다"
            );
            continue;
        }
        grouped.entry(base_name.to_owned()).or_default().push(ReplacedDir {
            stamp: suffix.parse::<u128>().ok(),
            name: name.to_owned(),
            path: entry.path(),
        });
    }
    if grouped.is_empty() {
        return Ok(());
    }
    let mut recovered_any = false;
    for (base_name, mut replaced) in grouped {
        replaced.sort_by(|left, right| left.stamp.cmp(&right.stamp).then_with(|| left.name.cmp(&right.name)));
        let published = parent.join(&base_name);
        let temporary = parent.join(format!("{base_name}.tmp"));
        match fs::symlink_metadata(&published) {
            Ok(metadata) if metadata.file_type().is_dir() => {
                for candidate in &replaced {
                    remove_path_if_exists(&candidate.path)?;
                }
                recovered_any = true;
            }
            Ok(_) => {
                tracing::warn!(
                    path = %published.display(),
                    base_name,
                    "게시 경로가 폴더가 아니어서 중단된 폴더 교체 복구를 건너뜁니다"
                );
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if is_ready_temp_dir(&temporary, ready_marker) {
                    fs::rename(&temporary, &published)?;
                    for candidate in &replaced {
                        remove_path_if_exists(&candidate.path)?;
                    }
                } else {
                    let (newest, older) = replaced.split_last().expect("교체 후보가 비어 있지 않다");
                    fs::rename(&newest.path, &published)?;
                    for candidate in older {
                        remove_path_if_exists(&candidate.path)?;
                    }
                }
                recovered_any = true;
            }
            Err(error) => return Err(error),
        }
    }
    if recovered_any {
        sync_dir(parent)?;
    }
    Ok(())
}

pub fn remove_entries_with_prefix(parent: &Path, prefix: &str) {
    let Ok(entries) = fs::read_dir(parent) else { return };
    for entry in entries.flatten() {
        if entry.file_name().to_str().is_some_and(|name| name.starts_with(prefix)) {
            let _ = remove_path_if_exists(&entry.path());
        }
    }
}

pub fn remove_path_if_exists(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if metadata.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[cfg(unix)]
    #[test]
    fn recover_ignores_non_directory_old_entries_and_restores_real_backup() {
        let dir = tempdir().unwrap();
        let parent = dir.path();
        let published = parent.join("20261124");
        let real_backup = parent.join("20261124.old-100");
        let stray_file = parent.join("20261124.old-999");
        let external_dir = parent.join("external-target");
        let stray_link = parent.join("20261124.old-998");

        fs::create_dir_all(&real_backup).unwrap();
        fs::write(real_backup.join("marker.txt"), b"real-backup").unwrap();
        fs::write(&stray_file, b"not-a-dir").unwrap();
        fs::create_dir_all(&external_dir).unwrap();
        std::os::unix::fs::symlink(&external_dir, &stray_link).unwrap();

        recover_interrupted_dir_swap(parent, "20261124", ".old-", Some("complete.json")).unwrap();

        assert!(fs::symlink_metadata(&published).unwrap().file_type().is_dir());
        assert_eq!(fs::read(published.join("marker.txt")).unwrap(), b"real-backup");
        assert!(!real_backup.exists());
        assert_eq!(fs::read(&stray_file).unwrap(), b"not-a-dir");
        assert!(fs::symlink_metadata(&stray_link).unwrap().file_type().is_symlink());
    }

    #[test]
    fn recover_does_not_promote_only_non_directory_old_file() {
        let dir = tempdir().unwrap();
        let parent = dir.path();
        let published = parent.join("20261124");
        let stray_file = parent.join("20261124.old-999");
        fs::write(&stray_file, b"not-a-dir").unwrap();

        recover_interrupted_dir_swap(parent, "20261124", ".old-", None).unwrap();

        assert!(!published.exists());
        assert_eq!(fs::read(&stray_file).unwrap(), b"not-a-dir");
    }

    #[cfg(unix)]
    #[test]
    fn recover_rejects_symlink_tmp_and_symlink_ready_marker_and_preserves_backup() {
        let dir = tempdir().unwrap();
        let parent = dir.path();
        let published = parent.join("20261124");
        let real_backup = parent.join("20261124.old-100");
        let external = dir.path().join("external-ready");
        let tmp_link = parent.join("20261124.tmp");

        fs::create_dir_all(&real_backup).unwrap();
        fs::write(real_backup.join("complete.json"), b"backup").unwrap();
        fs::create_dir_all(&external).unwrap();
        fs::write(external.join("complete.json"), b"hijack").unwrap();
        std::os::unix::fs::symlink(&external, &tmp_link).unwrap();

        recover_interrupted_dir_swap(parent, "20261124", ".old-", Some("complete.json")).unwrap();

        assert!(fs::symlink_metadata(&published).unwrap().file_type().is_dir());
        assert_eq!(fs::read(published.join("complete.json")).unwrap(), b"backup");
        assert!(!real_backup.exists());
        assert!(fs::symlink_metadata(&tmp_link).unwrap().file_type().is_symlink());

        let dir2 = tempdir().unwrap();
        let parent2 = dir2.path();
        let published2 = parent2.join("20261125");
        let real_backup2 = parent2.join("20261125.old-100");
        let tmp_dir2 = parent2.join("20261125.tmp");
        let external_file = parent2.join("outside-marker.json");

        fs::create_dir_all(&real_backup2).unwrap();
        fs::write(real_backup2.join("complete.json"), b"backup2").unwrap();
        fs::create_dir_all(&tmp_dir2).unwrap();
        fs::write(&external_file, b"hijack2").unwrap();
        std::os::unix::fs::symlink(&external_file, tmp_dir2.join("complete.json")).unwrap();

        recover_interrupted_dir_swap(parent2, "20261125", ".old-", Some("complete.json")).unwrap();

        assert!(fs::symlink_metadata(&published2).unwrap().file_type().is_dir());
        assert_eq!(fs::read(published2.join("complete.json")).unwrap(), b"backup2");
        assert!(!real_backup2.exists());
    }

    #[test]
    fn recover_picks_numerically_newest_backup_across_digit_boundary() {
        let dir = tempdir().unwrap();
        let parent = dir.path();
        let published = parent.join("20261124");
        let older = parent.join("20261124.old-90");
        let newer = parent.join("20261124.old-100");

        fs::create_dir_all(&older).unwrap();
        fs::write(older.join("version.txt"), b"v90").unwrap();
        fs::create_dir_all(&newer).unwrap();
        fs::write(newer.join("version.txt"), b"v100").unwrap();

        recover_interrupted_dir_swap(parent, "20261124", ".old-", None).unwrap();

        assert_eq!(fs::read(published.join("version.txt")).unwrap(), b"v100");
        assert!(!older.exists());
        assert!(!newer.exists());
    }

    #[test]
    fn swap_directory_fallback_succeeds_even_when_replaced_cleanup_fails() {
        let dir = tempdir().unwrap();
        let parent = dir.path();
        let published = parent.join("20261124");
        let temporary = parent.join(".20261124.tmp");

        fs::create_dir_all(&published).unwrap();
        fs::write(published.join("version.txt"), b"old").unwrap();
        fs::create_dir_all(&temporary).unwrap();
        fs::write(temporary.join("version.txt"), b"new").unwrap();

        let result = swap_directory_fallback(&temporary, &published, parent, "20261124.old-", |_| {
            Err(io::Error::other("injected cleanup failure"))
        });

        assert!(result.is_ok(), "unexpected error: {result:?}");
        assert_eq!(fs::read(published.join("version.txt")).unwrap(), b"new");
        assert!(!temporary.exists());

        recover_interrupted_dir_swap(parent, "20261124", ".old-", None).unwrap();
        let leftovers: Vec<_> = fs::read_dir(parent)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_str().is_some_and(|name| name.contains(".old-")))
            .collect();
        assert!(leftovers.is_empty());
    }
}
