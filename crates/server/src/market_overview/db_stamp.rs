use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct FileStamp {
    pub(super) len: u64,
    pub(super) modified_nanos: u128,
    pub(super) identity: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct DbStamp {
    pub(super) path: PathBuf,
    pub(super) main: FileStamp,
    pub(super) wal: Option<FileStamp>,
}

#[cfg(unix)]
fn file_identity(meta: &std::fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::ino(meta)
}

#[cfg(not(unix))]
fn file_identity(_meta: &std::fs::Metadata) -> u64 {
    0
}

async fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    let modified_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    Some(FileStamp { len: meta.len(), modified_nanos, identity: file_identity(&meta) })
}

pub(super) async fn db_stamp(path: &Path) -> Option<DbStamp> {
    let main = file_stamp(path).await?;
    let mut wal_os = path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let wal = file_stamp(Path::new(&wal_os)).await;
    Some(DbStamp { path: path.to_owned(), main, wal })
}
