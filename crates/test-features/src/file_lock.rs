use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(30);

fn is_awaited(lock_file: &Path) -> bool {
    let Ok(file) = std::fs::metadata(lock_file) else { return false };
    let inode = format!(":{}", file.ino());
    let locks = std::fs::read_to_string("/proc/locks").expect("/proc/locks를 읽지 못했습니다");
    locks.lines().any(|line| line.contains("->") && line.split_whitespace().any(|field| field.ends_with(&inode)))
}

pub fn until_awaited(lock_file: &Path, gave_up_waiting: impl Fn() -> bool) {
    let started = Instant::now();
    while !gave_up_waiting() && !is_awaited(lock_file) {
        assert!(started.elapsed() < LIMIT, "{}을 기다리는 쪽이 없습니다", lock_file.display());
        std::thread::sleep(Duration::from_millis(1));
    }
}
