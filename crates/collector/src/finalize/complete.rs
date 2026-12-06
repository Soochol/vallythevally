use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use domain::KstDate;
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

pub const COMPLETE_FILE_NAME: &str = "complete.json";
pub const COMPLETE_FORMAT_VERSION: u32 = 1;
pub const REPLACED_SUFFIX: &str = ".old-";
const DATE_FOLDER_LEN: usize = 8;

#[derive(Deserialize)]
pub(super) struct CompleteRecord {
    #[serde(default)]
    pub format_version: Option<u32>,
    #[serde(default)]
    pub verify: Option<CompleteVerify>,
    #[serde(default)]
    pub raw_files: Option<RawFiles>,
    #[serde(default)]
    pub stocks: Option<Vec<CompleteStock>>,
}

pub(super) struct VerifiedComplete {
    pub verify: CompleteVerify,
    pub stocks: Vec<CompleteStock>,
}

#[derive(Deserialize)]
pub(super) struct CompleteVerify {
    pub passed: bool,
    #[serde(default)]
    pub buckets: Option<usize>,
}

#[derive(Deserialize)]
pub(super) struct CompleteStock {
    pub code: String,
    #[serde(default)]
    pub registered: bool,
    #[serde(default)]
    pub received: bool,
    #[serde(default)]
    pub gaps: Vec<CompleteGap>,
}

#[derive(Deserialize)]
pub(super) struct CompleteGap {
    pub from_ms: i64,
    pub to_ms: i64,
}

pub(super) fn read_complete_record(day_store: &Path) -> io::Result<CompleteRecord> {
    let path = day_store.join(COMPLETE_FILE_NAME);
    let bytes = fs::read(&path)?;
    serde_json::from_slice(&bytes).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

pub(super) fn read_verified_complete(data_dir: &Path, date: u32) -> io::Result<VerifiedComplete> {
    let complete = read_complete_record(&store_dir(data_dir, date))?;
    let Some(format_version) = complete.format_version else {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "complete.json에 format_version이 없다"));
    };
    if format_version != COMPLETE_FORMAT_VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("complete.json 형식 버전이 맞지 않는다: {format_version}"),
        ));
    }
    let Some(verify) = complete.verify else {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "complete.json에 verify가 없다"));
    };
    if !verify.passed {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "원문 대조를 통과하지 못한 complete.json이다"));
    }
    let Some(stocks) = complete.stocks else {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "complete.json에 stocks가 없다"));
    };
    Ok(VerifiedComplete { verify, stocks })
}

pub(super) fn list_complete_days(data_dir: &Path) -> io::Result<Vec<u32>> {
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
