use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn write_atomic<T: Serialize>(path: &Path, records: &[T]) -> std::io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("ledger");
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!("{name}.tmp.{}.{seq}", std::process::id()));
    let mut file = std::fs::File::create(&tmp)?;
    for record in records {
        let line = serde_json::to_string(record).map_err(std::io::Error::other)?;
        file.write_all(line.as_bytes())?;
        file.write_all(b"\n")?;
    }
    file.sync_all()?;
    std::fs::rename(&tmp, path)
}

pub(crate) fn finished_lines(text: &str) -> (&str, u64) {
    if text.is_empty() || text.ends_with('\n') {
        return (text, 0);
    }
    (&text[..text.rfind('\n').map_or(0, |end| end + 1)], 1)
}
