use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use domain::KstDate;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use super::check::VerifyReport;
use super::observation::{ObservationSummary, read_observation};
use super::raw_files::RawFiles;
use super::coverage::{CoverageInput, StockCoverage, build_coverage, read_journal, read_timelines};
use super::{store_dir, temporary_store_dir};
use crate::build::store::write_atomically;
use crate::keys::KeyRole;
use crate::plan::{PlanFile, plan_path, read_plan};
use crate::protocol::RealType;

pub const COMPLETE_FILE_NAME: &str = server::collected_store::warm::SEAL_FILE_NAME;
pub const COMPLETE_FORMAT_VERSION: u32 = 1;
pub const REPLACED_SUFFIX: &str = ".old-";
const DATE_FOLDER_LEN: usize = 8;

#[derive(Deserialize)]
struct CompleteVersionHeader {
    #[serde(default)]
    format_version: Option<u32>,
}

#[derive(Deserialize)]
struct CompleteVerifyGate {
    #[serde(default)]
    verify: Option<CompleteVerifyPassed>,
}

#[derive(Deserialize)]
struct CompleteVerifyPassed {
    passed: bool,
}

pub(super) fn read_complete_json<T: DeserializeOwned>(day_store: &Path) -> io::Result<T> {
    let bytes = fs::read(day_store.join(COMPLETE_FILE_NAME))?;
    parse_complete_json(&bytes)
}

pub(super) fn read_complete_for_version<T: DeserializeOwned>(day_store: &Path, expected_version: u32) -> io::Result<Option<T>> {
    let bytes = fs::read(day_store.join(COMPLETE_FILE_NAME))?;
    let format_version = require_format_version(&bytes)?;
    if format_version != expected_version {
        return Ok(None);
    }
    parse_complete_json(&bytes).map(Some)
}

pub(super) fn read_verified_complete_json<T: DeserializeOwned>(data_dir: &Path, date: u32) -> io::Result<T> {
    let bytes = fs::read(store_dir(data_dir, date).join(COMPLETE_FILE_NAME))?;
    let format_version = require_format_version(&bytes)?;
    if format_version != COMPLETE_FORMAT_VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("complete.json 형식 버전이 맞지 않는다: {format_version}"),
        ));
    }
    let gate: CompleteVerifyGate = parse_complete_json(&bytes)?;
    let Some(verify) = gate.verify else {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "complete.json에 verify가 없다"));
    };
    if !verify.passed {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "원문 대조를 통과하지 못한 complete.json이다"));
    }
    parse_complete_json(&bytes)
}

fn require_format_version(bytes: &[u8]) -> io::Result<u32> {
    let header: CompleteVersionHeader = parse_complete_json(bytes)?;
    header.format_version.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "complete.json에 format_version이 없다"))
}

fn parse_complete_json<T: DeserializeOwned>(bytes: &[u8]) -> io::Result<T> {
    serde_json::from_slice(bytes).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

pub(crate) fn list_complete_days(data_dir: &Path) -> io::Result<Vec<u32>> {
    let entries = match fs::read_dir(store_root(data_dir)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut dates = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|text| text.len() == DATE_FOLDER_LEN && !text.starts_with('0') && KstDate::parse_yyyymmdd(text).is_some()) else {
            continue;
        };
        if entry.file_type()?.is_dir()
            && let Ok(date) = name.parse::<u32>()
            && store_dir(data_dir, date).join(COMPLETE_FILE_NAME).is_file()
        {
            dates.push(date);
        }
    }
    dates.sort_unstable();
    Ok(dates)
}

#[derive(Debug, Serialize)]
pub struct VerifySummary {
    pub passed: bool,
    pub mismatch_count: u64,
    pub buckets: usize,
    pub lines_total: u64,
    pub lines_finalized: u64,
    pub lines_control: u64,
    pub lines_unfinalized: u64,
}

#[derive(Debug, Serialize)]
pub struct KeySummary {
    pub name: String,
    pub role: KeyRole,
    pub stocks: usize,
    pub market_types: Vec<RealType>,
    pub load: u64,
}

#[derive(Debug, Serialize)]
pub struct PlanSummary {
    pub created_at: String,
    pub active_keys: usize,
    pub universe_replaced: bool,
    pub planned_stocks: usize,
    pub excluded: usize,
    pub unregistered: usize,
    pub alerts: Vec<String>,
    pub keys: Vec<KeySummary>,
}

#[derive(Debug, Serialize)]
pub struct CompleteFile {
    pub format_version: u32,
    pub date: u32,
    pub verify: VerifySummary,
    pub plan: Option<PlanSummary>,
    pub observation: ObservationSummary,
    pub raw_files: RawFiles,
    pub stocks: Vec<StockCoverage>,
}

fn summarize_plan(plan: &PlanFile) -> PlanSummary {
    PlanSummary {
        created_at: plan.created_at.clone(),
        active_keys: plan.input.active_keys,
        universe_replaced: plan.input.universe_replaced.is_some(),
        planned_stocks: plan.keys.iter().map(|share| share.stocks.len()).sum::<usize>() + plan.excluded.len() + plan.unregistered.len(),
        excluded: plan.excluded.len(),
        unregistered: plan.unregistered.len(),
        alerts: plan.alerts.clone(),
        keys: plan
            .keys
            .iter()
            .map(|share| KeySummary {
                name: share.name.as_str().to_owned(),
                role: share.role,
                stocks: share.stocks.len(),
                market_types: share.market_types.clone(),
                load: share.load,
            })
            .collect(),
    }
}

pub fn build_complete(data_dir: &Path, date: u32, report: &VerifyReport, raw_files: RawFiles) -> io::Result<CompleteFile> {
    let plan = if plan_path(data_dir, date).exists() {
        Some(read_plan(data_dir, date).map_err(|error| io::Error::other(error.to_string()))?)
    } else {
        None
    };
    let journal = read_journal(data_dir, date)?;
    let observation = read_observation(data_dir, date)?;
    let timelines = read_timelines(data_dir, date)?;
    let stocks = build_coverage(&CoverageInput { plan: plan.as_ref(), journal: &journal, timelines: &timelines, symbol_messages: &report.symbol_messages });
    Ok(CompleteFile {
        format_version: COMPLETE_FORMAT_VERSION,
        date,
        verify: VerifySummary {
            passed: report.passed,
            mismatch_count: report.mismatch_count,
            buckets: report.buckets,
            lines_total: report.lines.total,
            lines_finalized: report.lines.finalized,
            lines_control: report.lines.control,
            lines_unfinalized: report.lines.unfinalized.total,
        },
        plan: plan.as_ref().map(summarize_plan),
        observation,
        raw_files,
        stocks,
    })
}

pub fn write_complete(store_dir: &Path, complete: &CompleteFile) -> io::Result<()> {
    let mut bytes = serde_json::to_vec_pretty(complete).expect("정리 완료 표시는 항상 JSON이 된다");
    bytes.push(b'\n');
    write_atomically(&store_dir.join(COMPLETE_FILE_NAME), &bytes)
}

fn store_root(data_dir: &Path) -> PathBuf {
    store_dir(data_dir, 0).parent().expect("저장소 폴더에는 부모가 있다").to_path_buf()
}

pub fn recover_interrupted_swap(data_dir: &Path, date: u32) -> io::Result<()> {
    crate::fs_util::recover_interrupted_dir_swap(&store_root(data_dir), &date.to_string(), REPLACED_SUFFIX, Some(COMPLETE_FILE_NAME))
}

pub fn recover_all_interrupted_swaps(data_dir: &Path) -> io::Result<()> {
    crate::fs_util::recover_interrupted_dir_swaps(&store_root(data_dir), REPLACED_SUFFIX, Some(COMPLETE_FILE_NAME))
}

pub fn publish_store(data_dir: &Path, date: u32) -> io::Result<()> {
    let published = store_dir(data_dir, date);
    let temporary = temporary_store_dir(data_dir, date);
    crate::fs_util::swap_directory(&temporary, &published, &format!("{date}{REPLACED_SUFFIX}"))
}
