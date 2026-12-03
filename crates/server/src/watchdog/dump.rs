use std::fmt::Write as _;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::report::DiagnosticReport;

pub(super) const MAX_RETAINED_DUMPS: usize = 20;
pub(super) const DUMP_FILE_PREFIX: &str = "watchdog-hang-";
pub(super) const DUMP_FILE_SUFFIX: &str = ".txt";
pub(super) const STDERR_FLUSH_TIMEOUT: Duration = Duration::from_millis(250);

pub(super) fn write_report_file(dump_dir: &Path, report: &DiagnosticReport, rendered: &str) -> Option<PathBuf> {
    fs::create_dir_all(dump_dir).ok()?;
    let mut temp = tempfile::NamedTempFile::new_in(dump_dir).ok()?;
    temp.write_all(rendered.as_bytes()).ok()?;
    temp.flush().ok()?;
    let saved_path = persist_unique_dump(temp, dump_dir, report.captured_at_unix_secs, report.pid)?;
    prune_old_dumps(dump_dir, MAX_RETAINED_DUMPS);
    Some(saved_path)
}

fn persist_unique_dump(
    mut temp: tempfile::NamedTempFile,
    dump_dir: &Path,
    captured_at_unix_secs: u64,
    pid: u32,
) -> Option<PathBuf> {
    for attempt in 0..100u32 {
        let name = if attempt == 0 {
            format!("{DUMP_FILE_PREFIX}{captured_at_unix_secs}-pid{pid}{DUMP_FILE_SUFFIX}")
        } else {
            format!("{DUMP_FILE_PREFIX}{captured_at_unix_secs}-pid{pid}-{attempt}{DUMP_FILE_SUFFIX}")
        };
        let target = dump_dir.join(name);
        match temp.persist_noclobber(&target) {
            Ok(_) => return Some(target),
            Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = err.file;
            }
            Err(_) => return None,
        }
    }
    None
}

pub(super) fn prune_old_dumps(dump_dir: &Path, max_retained: usize) {
    let Ok(entries) = fs::read_dir(dump_dir) else {
        return;
    };
    let mut dumps: Vec<((u64, SystemTime, String), PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_file() {
                return None;
            }
            let name = entry.file_name().to_str()?.to_owned();
            if !name.starts_with(DUMP_FILE_PREFIX) || !name.ends_with(DUMP_FILE_SUFFIX) {
                return None;
            }
            let key = dump_sort_key(&path, &name);
            Some((key, path))
        })
        .collect();
    if dumps.len() <= max_retained {
        return;
    }
    dumps.sort_by(|(a, _), (b, _)| a.cmp(b));
    let remove_count = dumps.len() - max_retained;
    for (_, path) in dumps.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

fn dump_sort_key(path: &Path, name: &str) -> (u64, SystemTime, String) {
    let parsed_secs = name
        .strip_prefix(DUMP_FILE_PREFIX)
        .and_then(|rest| rest.split('-').next())
        .and_then(|secs| secs.parse::<u64>().ok())
        .unwrap_or(0);
    let modified = fs::metadata(path)
        .and_then(|meta| meta.modified())
        .unwrap_or(UNIX_EPOCH);
    (parsed_secs, modified, name.to_owned())
}

pub(super) fn emit_stderr_bounded(dump_path: Option<&Path>, rendered: String, timeout: Duration) {
    let mut payload = String::with_capacity(rendered.len() + 128);
    payload.push_str("=== VALLY SERVER WATCHDOG DETECTED RUNTIME HANG ===\n");
    match dump_path {
        Some(path) => {
            let _ = writeln!(payload, "watchdog dump: {}", path.display());
        }
        None => {
            payload.push_str("watchdog dump: unavailable\n");
        }
    }
    payload.push_str(&rendered);
    if !payload.ends_with('\n') {
        payload.push('\n');
    }
    let (done_tx, done_rx) = mpsc::sync_channel::<()>(1);
    let spawned = std::thread::Builder::new()
        .name("vally-watchdog-stderr".to_owned())
        .spawn(move || {
            let mut stderr = std::io::stderr().lock();
            let _ = stderr.write_all(payload.as_bytes());
            let _ = stderr.flush();
            let _ = done_tx.send(());
        });
    if spawned.is_ok() {
        let _ = done_rx.recv_timeout(timeout);
    }
}
