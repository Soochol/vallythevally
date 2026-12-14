use std::path::Path;
use std::sync::atomic::Ordering;

use super::schema::{connect_read_only, wal_extension};
use super::{Store, StoreError};

impl Store {
    pub fn reopen_read_only(&self, path: &Path) -> Result<(), StoreError> {
        let fresh = connect_read_only(path, self.duckdb_threads)?;
        let mut conn = self.conn.lock().expect("스크리너 저장소 잠금");
        *conn = Some(fresh);
        self.configured.store(true, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    pub fn export_copy(&self, target: &Path) -> Result<(), StoreError> {
        self.export_copy_with(target, |file| std::fs::File::open(file)?.sync_all(), sync_directory)
    }

    pub(super) fn export_copy_with(
        &self,
        target: &Path,
        sync_file: impl FnOnce(&Path) -> std::io::Result<()>,
        sync_dir: impl FnOnce(&Path) -> std::io::Result<()>,
    ) -> Result<(), StoreError> {
        let staging = target.with_extension("staging");
        let wal = staging.with_extension(wal_extension(&staging));
        for file in [&staging, &wal] {
            match std::fs::remove_file(file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(StoreError(format!("{}를 지울 수 없습니다: {e}", file.display()))),
                _ => {}
            }
        }
        let quoted = staging.to_str().ok_or_else(|| StoreError(format!("{}는 UTF-8 경로가 아닙니다", staging.display())))?.replace('\'', "''");
        {
            let conn = self.open_conn()?;
            let source: String = conn.query_row("SELECT current_database()", [], |row| row.get(0))?;
            conn.execute_batch(&format!("ATTACH '{quoted}' AS screener_copy; COPY FROM DATABASE \"{}\" TO screener_copy; DETACH screener_copy;", source.replace('"', "\"\"")))?;
        }
        finalize_staged_copy(&staging, &wal, target, sync_file, sync_dir)
    }
}

pub(super) fn finalize_staged_copy(
    staging: &Path,
    wal: &Path,
    target: &Path,
    sync_file: impl FnOnce(&Path) -> std::io::Result<()>,
    sync_dir: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<(), StoreError> {
    if wal.try_exists().map_err(|e| StoreError(format!("{}를 확인할 수 없습니다: {e}", wal.display())))? {
        return Err(StoreError(format!("사본 내보내기 뒤 WAL 파일({})이 남아 있어 옮기지 않습니다", wal.display())));
    }
    sync_file(staging).map_err(|e| StoreError(format!("{}를 동기화할 수 없습니다: {e}", staging.display())))?;
    std::fs::rename(staging, target).map_err(|e| StoreError(format!("{}를 {}로 옮길 수 없습니다: {e}", staging.display(), target.display())))?;
    let folder = target.parent().filter(|dir| !dir.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    sync_dir(folder).map_err(|e| StoreError(format!("{} 폴더를 동기화할 수 없습니다: {e}", folder.display())))
}

fn sync_directory(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::fs::File::open(dir)?.sync_all()?;
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
    }
    Ok(())
}
