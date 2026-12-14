use std::io::ErrorKind;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FileStamp {
    pub len: u64,
    pub modified: Option<SystemTime>,
    pub ino: Option<u64>,
}

impl FileStamp {
    pub(crate) fn token(&self) -> String {
        let nanos = self
            .modified
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0u128, |d| d.as_nanos());
        format!("{}-{nanos}-{}", self.len, self.ino.unwrap_or(0))
    }
}

pub(crate) fn read_path_stamp(path: &Path) -> Result<Option<FileStamp>, String> {
    match std::fs::metadata(path) {
        Ok(meta) => {
            #[cfg(unix)]
            let ino = {
                use std::os::unix::fs::MetadataExt;
                Some(meta.ino())
            };
            #[cfg(not(unix))]
            let ino = None;
            Ok(Some(FileStamp { len: meta.len(), modified: meta.modified().ok(), ino }))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}를 확인할 수 없습니다: {e}", path.display())),
    }
}
