use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::io;
use std::path::Path;
use std::process::ExitCode;

use domain::KstTime;
use serde::{Deserialize, Serialize};
use server::clock::Clock;

use crate::args::Arguments;
use crate::collect::config::process_variables;
use crate::fs_util::write_atomically;
use crate::history::config::{STATUS_SPEC, load_state_dir, status_file_path};

pub const STATUS_FORMAT_VERSION: u32 = 1;
pub const STALE_AFTER_SECS: i64 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryPhase {
    Starting,
    WaitingWindow,
    MaintenancePause,
    Nightly,
    MorningCheck,
    Backfill,
    Idle,
    MissingUniverse,
    DailyLimitStopped,
    Stopped,
}

impl HistoryPhase {
    pub const fn label(self) -> &'static str {
        match self {
            HistoryPhase::Starting => "starting",
            HistoryPhase::WaitingWindow => "waiting_window",
            HistoryPhase::MaintenancePause => "maintenance_pause",
            HistoryPhase::Nightly => "nightly",
            HistoryPhase::MorningCheck => "morning_check",
            HistoryPhase::Backfill => "backfill",
            HistoryPhase::Idle => "idle",
            HistoryPhase::MissingUniverse => "missing_universe",
            HistoryPhase::DailyLimitStopped => "daily_limit_stopped",
            HistoryPhase::Stopped => "stopped",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct KindProgress {
    pub done: usize,
    pub failed: usize,
    pub total: usize,
    pub missing_day: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NightlyStatus {
    pub target_day: Option<String>,
    pub kinds: BTreeMap<String, KindProgress>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackfillStatus {
    pub stage: Option<String>,
    pub completed_series: usize,
    pub total_series: usize,
    pub daily_limit_reached: bool,
    pub ka10008_rows_per_page: Option<usize>,
    pub estimated_remaining_requests: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectorDailyStatus {
    pub target_day: Option<String>,
    pub done: usize,
    pub failed: usize,
    pub total: usize,
    pub filled_series: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryStatus {
    pub version: u32,
    pub updated_at_unix: i64,
    pub phase: HistoryPhase,
    pub seals: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub unsealed_floors: BTreeMap<String, String>,
    pub nightly: NightlyStatus,
    #[serde(default)]
    pub sector_daily: SectorDailyStatus,
    pub backfill: BackfillStatus,
    pub pending_adjustments: usize,
    pub dropped_rows: u64,
    pub requests_day: String,
    pub requests_today: u64,
    pub last_error: Option<String>,
    pub universe_reason: Option<String>,
}

#[derive(Serialize)]
struct StatusJsonView<'a> {
    present: bool,
    stale: bool,
    age_secs: Option<i64>,
    status: Option<&'a HistoryStatus>,
}

pub fn write_status(state_dir: &Path, status: &HistoryStatus) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(status).map_err(io::Error::other)?;
    write_atomically(&status_file_path(state_dir), &bytes)
}

pub fn read_status(state_dir: &Path) -> Result<Option<HistoryStatus>, String> {
    let path = status_file_path(state_dir);
    let raw = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("히스토리 상태 파일({})을 읽지 못했습니다: {error}", path.display())),
    };
    let parsed: HistoryStatus = serde_json::from_slice(&raw)
        .map_err(|error| format!("히스토리 상태 파일({}) 형식이 올바르지 않습니다: {error}", path.display()))?;
    Ok(Some(parsed))
}

pub fn status_age_secs(status: &HistoryStatus, now: KstTime) -> i64 {
    now.unix().saturating_sub(status.updated_at_unix)
}

pub fn is_stale(status: &HistoryStatus, now: KstTime) -> bool {
    status_age_secs(status, now) > STALE_AFTER_SECS
}

pub fn render_status_text(status: Option<&HistoryStatus>, now: KstTime) -> String {
    let Some(status) = status else {
        return "창고 없음: 히스토리 상태 파일을 찾지 못했습니다.".to_owned();
    };
    let mut out = String::new();
    let age = status_age_secs(status, now);
    let _ = writeln!(out, "단계: {}", status.phase.label());
    let _ = writeln!(out, "갱신: {} ({}초 전)", KstTime::from_unix(status.updated_at_unix), age);
    if age > STALE_AFTER_SECS {
        let _ = writeln!(out, "경고: 상태 파일이 5분 넘게 낡았습니다 ({}초 경과)", age);
    }
    if status.seals.is_empty() {
        let _ = writeln!(out, "봉인: 없음");
    } else {
        let joined: Vec<String> = status.seals.iter().map(|(kind, day)| format!("{kind}={day}")).collect();
        let _ = writeln!(out, "봉인: {}", joined.join(", "));
    }
    let target_day = status.nightly.target_day.as_deref().unwrap_or("-");
    let _ = writeln!(out, "야간 갱신 대상: {target_day}");
    for (kind, progress) in &status.nightly.kinds {
        let _ = writeln!(
            out,
            "  - {kind}: {}/{} 완료 (실패 {}, 당일누락 {})",
            progress.done, progress.total, progress.failed, progress.missing_day
        );
    }
    let sector_day = status.sector_daily.target_day.as_deref().unwrap_or("-");
    let sector_total = if status.sector_daily.total == 0 {
        crate::history::sector_index_codes().len()
    } else {
        status.sector_daily.total
    };
    let _ = writeln!(
        out,
        "업종 일봉: 대상={sector_day}, 당일={}/{} 완료 (실패 {}), 창고채움={}/{}",
        status.sector_daily.done,
        sector_total,
        status.sector_daily.failed,
        status.sector_daily.filled_series,
        sector_total
    );
    let stage = status.backfill.stage.as_deref().unwrap_or("-");
    let _ = writeln!(
        out,
        "백필: 단계={stage}, 완료={}/{}, 일일한도={}, 예상남은요청={}",
        status.backfill.completed_series,
        status.backfill.total_series,
        status.backfill.daily_limit_reached,
        status.backfill.estimated_remaining_requests
    );
    if let Some(rows_per_page) = status.backfill.ka10008_rows_per_page {
        let _ = writeln!(out, "ka10008 쪽당 행 수: {rows_per_page}");
    }
    let _ = writeln!(
        out,
        "수정주가 대기: {}, 버린 행: {}, 요청 수({}): {}",
        status.pending_adjustments, status.dropped_rows, status.requests_day, status.requests_today
    );
    if let Some(reason) = &status.universe_reason {
        let _ = writeln!(out, "종목 목록 사유: {reason}");
    }
    if let Some(error) = &status.last_error {
        let _ = writeln!(out, "마지막 오류: {error}");
    }
    out.trim_end().to_owned()
}

pub fn render_status_json(status: Option<&HistoryStatus>, now: KstTime) -> String {
    let view = match status {
        Some(status) => {
            let age = status_age_secs(status, now);
            StatusJsonView {
                present: true,
                stale: age > STALE_AFTER_SECS,
                age_secs: Some(age),
                status: Some(status),
            }
        }
        None => StatusJsonView {
            present: false,
            stale: false,
            age_secs: None,
            status: None,
        },
    };
    serde_json::to_string_pretty(&view).expect("상태 JSON 직렬화")
}

pub fn run_status(arguments: &[String]) -> ExitCode {
    let parsed = match Arguments::parse(arguments, &STATUS_SPEC) {
        Ok(args) => args,
        Err(error) => {
            eprintln!("history status: {error}");
            return ExitCode::from(2);
        }
    };
    let state_dir = match load_state_dir(&parsed, &process_variables()) {
        Ok(dir) => dir,
        Err(error) => {
            eprintln!("history status: {error}");
            return ExitCode::from(2);
        }
    };
    let status = match read_status(&state_dir) {
        Ok(status) => status,
        Err(error) => {
            eprintln!("history status: {error}");
            return ExitCode::FAILURE;
        }
    };
    let now = Clock::system().now();
    if parsed.flag("json") {
        println!("{}", render_status_json(status.as_ref(), now));
    } else {
        println!("{}", render_status_text(status.as_ref(), now));
    }
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use domain::KstDate;
    use server::clock::kst;

    use super::*;

    fn sample_status(updated_at_unix: i64) -> HistoryStatus {
        let mut seals = BTreeMap::new();
        seals.insert("daily".to_owned(), "20261106".to_owned());
        seals.insert("minute".to_owned(), "20261106".to_owned());
        let mut kinds = BTreeMap::new();
        kinds.insert("daily".to_owned(), KindProgress { done: 100, failed: 1, total: 101, missing_day: 2 });
        HistoryStatus {
            version: STATUS_FORMAT_VERSION,
            updated_at_unix,
            phase: HistoryPhase::Backfill,
            seals,
            unsealed_floors: BTreeMap::new(),
            nightly: NightlyStatus { target_day: Some("20261106".to_owned()), kinds },
            sector_daily: SectorDailyStatus {
                target_day: Some("20261106".to_owned()),
                done: 44,
                failed: 0,
                total: 44,
                filled_series: 44,
            },
            backfill: BackfillStatus {
                stage: Some("daily".to_owned()),
                completed_series: 50,
                total_series: 200,
                daily_limit_reached: false,
                ka10008_rows_per_page: Some(25),
                estimated_remaining_requests: 150,
            },
            pending_adjustments: 3,
            dropped_rows: 7,
            requests_day: "20261106".to_owned(),
            requests_today: 420,
            last_error: Some("일시 오류".to_owned()),
            universe_reason: None,
        }
    }

    #[test]
    fn writes_and_reads_status_atomically() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_status(dir.path()).unwrap(), None);

        let status = sample_status(1_794_000_000);
        write_status(dir.path(), &status).unwrap();
        assert_eq!(read_status(dir.path()).unwrap(), Some(status));
    }

    #[test]
    fn renders_missing_status_and_stale_threshold() {
        let now = kst(KstDate::new(2026, 11, 6).unwrap(), 21, 0, 0);
        let missing = render_status_text(None, now);
        assert!(missing.contains("창고 없음"), "{missing}");

        let fresh = sample_status(now.unix() - STALE_AFTER_SECS);
        let fresh_text = render_status_text(Some(&fresh), now);
        assert!(!fresh_text.contains("5분 넘게 낡았습니다"), "{fresh_text}");
        assert!(fresh_text.contains("daily=20261106"), "{fresh_text}");
        assert!(fresh_text.contains("100/101"), "{fresh_text}");
        assert!(fresh_text.contains("업종 일봉: 대상=20261106, 당일=44/44 완료 (실패 0), 창고채움=44/44"), "{fresh_text}");

        let stale = sample_status(now.unix() - STALE_AFTER_SECS - 1);
        let stale_text = render_status_text(Some(&stale), now);
        assert!(stale_text.contains("5분 넘게 낡았습니다"), "{stale_text}");
    }

    #[test]
    fn renders_json_without_secret_or_key_name_fields() {
        let now = kst(KstDate::new(2026, 11, 6).unwrap(), 21, 0, 0);
        let status = sample_status(now.unix() - 400);
        let json_text = render_status_json(Some(&status), now);
        let value: serde_json::Value = serde_json::from_str(&json_text).unwrap();
        assert_eq!(value["present"], true);
        assert_eq!(value["stale"], true);
        assert_eq!(value["age_secs"], 400);
        assert_eq!(value["status"]["version"], STATUS_FORMAT_VERSION);

        let obj = value["status"].as_object().unwrap();
        for forbidden in ["key", "key_name", "lane", "token", "secret", "app_key", "app_secret"] {
            assert!(!obj.contains_key(forbidden), "unexpected field {forbidden}");
        }

        let missing_json = render_status_json(None, now);
        let missing_value: serde_json::Value = serde_json::from_str(&missing_json).unwrap();
        assert_eq!(missing_value["present"], false);
        assert_eq!(missing_value["stale"], false);
        assert!(missing_value["age_secs"].is_null());
        assert!(missing_value["status"].is_null());
    }
}
