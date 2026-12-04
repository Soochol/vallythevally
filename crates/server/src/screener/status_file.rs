use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::api::{KstDate, UnixSeconds, UpdateOrigin, UpdatePhase};

pub const STATUS_FILE_VERSION: u32 = 1;
pub const HEARTBEAT_STALE_SECS: i64 = 120;

pub fn status_file_path(copy_path: &Path) -> PathBuf {
    copy_path.with_extension("status.json")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DaemonRunState {
    Idle,
    Updating {
        phase: UpdatePhase,
        done: u32,
        total: u32,
        full: bool,
        origin: UpdateOrigin,
    },
    Failed {
        error: String,
    },
    Paused,
    FeedUnavailable {
        error: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefetchSummaryStatus {
    pub pending: u32,
    pub full: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRecord {
    pub at: UnixSeconds,
    pub bytes: u64,
    pub millis: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyStatusFile {
    pub v: u32,
    pub state: DaemonRunState,
    pub last_day: Option<KstDate>,
    pub need_day: Option<KstDate>,
    pub refetch: RefetchSummaryStatus,
    pub last_export: Option<ExportRecord>,
    pub next_check_at: Option<UnixSeconds>,
    pub copy_path: String,
    pub heartbeat_at: UnixSeconds,
}

pub fn read_status_file(copy_path: &Path) -> Option<CopyStatusFile> {
    let bytes = std::fs::read(status_file_path(copy_path)).ok()?;
    let parsed: CopyStatusFile = serde_json::from_slice(&bytes).ok()?;
    (parsed.v == STATUS_FILE_VERSION).then_some(parsed)
}
