use std::path::{Path, PathBuf};

use domain::KstTime;
use serde::{Deserialize, Serialize};

use crate::api::{KstDate, ScreenerWriterState, ScreenerWriterStatus, UnixSeconds, UpdateOrigin, UpdatePhase};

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

pub fn writer_status_when_daemon_enabled(
    file: Option<&CopyStatusFile>,
    copy_last_day: Option<domain::KstDate>,
    need_day: Option<domain::KstDate>,
    now: KstTime,
) -> Option<ScreenerWriterStatus> {
    file.map(|file| resolve_writer_status(Some(file), copy_last_day, need_day, now))
}

pub fn resolve_writer_status(
    file: Option<&CopyStatusFile>,
    copy_last_day: Option<domain::KstDate>,
    need_day: Option<domain::KstDate>,
    now: KstTime,
) -> ScreenerWriterStatus {
    let Some(file) = file else {
        return ScreenerWriterStatus { state: ScreenerWriterState::NotRunning, at: None };
    };
    if now.unix().saturating_sub(file.heartbeat_at.0) > HEARTBEAT_STALE_SECS {
        return ScreenerWriterStatus { state: ScreenerWriterState::NotRunning, at: Some(file.heartbeat_at) };
    }
    match &file.state {
        DaemonRunState::Updating { .. } => ScreenerWriterStatus { state: ScreenerWriterState::Updating, at: Some(file.heartbeat_at) },
        DaemonRunState::Failed { .. } | DaemonRunState::FeedUnavailable { .. } => {
            ScreenerWriterStatus { state: ScreenerWriterState::Failed, at: Some(file.heartbeat_at) }
        }
        DaemonRunState::Idle | DaemonRunState::Paused => {
            let at = file.last_export.map(|export| export.at).or(Some(file.heartbeat_at));
            let effective_need = need_day.or_else(|| file.need_day.map(|day| day.0));
            let up_to_date = match (copy_last_day, effective_need) {
                (Some(last), Some(need)) => last >= need,
                (Some(_), None) => true,
                (None, _) => false,
            };
            let state = if up_to_date { ScreenerWriterState::Ready } else { ScreenerWriterState::Stale };
            ScreenerWriterStatus { state, at }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_file(state: DaemonRunState, heartbeat_at: i64) -> CopyStatusFile {
        CopyStatusFile {
            v: STATUS_FILE_VERSION,
            state,
            last_day: Some(KstDate(domain::KstDate::new(2026, 11, 6).unwrap())),
            need_day: Some(KstDate(domain::KstDate::new(2026, 11, 6).unwrap())),
            refetch: RefetchSummaryStatus { pending: 0, full: false },
            last_export: Some(ExportRecord { at: UnixSeconds(1_762_420_000), bytes: 1024, millis: 12 }),
            next_check_at: None,
            copy_path: "/tmp/screener-copy.duckdb".into(),
            heartbeat_at: UnixSeconds(heartbeat_at),
        }
    }

    #[test]
    fn a_copy_without_a_daemon_status_file_carries_no_writer_status_and_a_stale_file_still_does() {
        let day6 = domain::KstDate::new(2026, 11, 6).unwrap();
        let now = KstTime::from_unix(1_762_421_000);
        assert_eq!(writer_status_when_daemon_enabled(None, Some(day6), Some(day6), now), None);
        let stale = sample_file(DaemonRunState::Idle, now.unix() - HEARTBEAT_STALE_SECS - 1);
        assert_eq!(
            writer_status_when_daemon_enabled(Some(&stale), Some(day6), Some(day6), now).map(|status| status.state),
            Some(ScreenerWriterState::NotRunning)
        );
    }

    #[test]
    fn resolve_writer_status_maps_all_states_and_heartbeat_timeout() {
        let day5 = domain::KstDate::new(2026, 11, 5).unwrap();
        let day6 = domain::KstDate::new(2026, 11, 6).unwrap();
        let now = KstTime::from_unix(1_762_421_000);

        let missing = resolve_writer_status(None, Some(day6), Some(day6), now);
        assert_eq!(missing, ScreenerWriterStatus { state: ScreenerWriterState::NotRunning, at: None });

        let stale_heartbeat = sample_file(DaemonRunState::Idle, now.unix() - HEARTBEAT_STALE_SECS - 1);
        assert_eq!(
            resolve_writer_status(Some(&stale_heartbeat), Some(day6), Some(day6), now),
            ScreenerWriterStatus { state: ScreenerWriterState::NotRunning, at: Some(stale_heartbeat.heartbeat_at) }
        );

        let at_limit = sample_file(DaemonRunState::Idle, now.unix() - HEARTBEAT_STALE_SECS);
        assert_eq!(
            resolve_writer_status(Some(&at_limit), Some(day6), Some(day6), now),
            ScreenerWriterStatus { state: ScreenerWriterState::Ready, at: Some(UnixSeconds(1_762_420_000)) }
        );

        let stale_copy = sample_file(DaemonRunState::Idle, now.unix() - 10);
        assert_eq!(
            resolve_writer_status(Some(&stale_copy), Some(day5), Some(day6), now),
            ScreenerWriterStatus { state: ScreenerWriterState::Stale, at: Some(UnixSeconds(1_762_420_000)) }
        );
        assert_eq!(
            resolve_writer_status(Some(&stale_copy), None, None, now),
            ScreenerWriterStatus { state: ScreenerWriterState::Stale, at: Some(UnixSeconds(1_762_420_000)) }
        );

        let updating = sample_file(
            DaemonRunState::Updating { phase: UpdatePhase::Recent, done: 5, total: 10, full: false, origin: UpdateOrigin::Manual },
            now.unix() - 5,
        );
        assert_eq!(
            resolve_writer_status(Some(&updating), Some(day5), Some(day6), now),
            ScreenerWriterStatus { state: ScreenerWriterState::Updating, at: Some(updating.heartbeat_at) }
        );

        let failed = sample_file(DaemonRunState::Failed { error: "boom".into() }, now.unix() - 5);
        assert_eq!(
            resolve_writer_status(Some(&failed), Some(day6), Some(day6), now),
            ScreenerWriterStatus { state: ScreenerWriterState::Failed, at: Some(failed.heartbeat_at) }
        );

        let feed_down = sample_file(DaemonRunState::FeedUnavailable { error: "sock".into() }, now.unix() - 5);
        assert_eq!(
            resolve_writer_status(Some(&feed_down), Some(day6), Some(day6), now),
            ScreenerWriterStatus { state: ScreenerWriterState::Failed, at: Some(feed_down.heartbeat_at) }
        );
    }
}
