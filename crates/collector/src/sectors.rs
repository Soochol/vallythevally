use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use broker_io::kiwoom::api::SectorCodeList;
use broker_io::kiwoom::rest::{ContKey, KiwoomError, KiwoomRest, MergeScope, Priority};
use broker_io::market_source::MAX_LIST_PAGES;

use crate::build::store::write_atomically;
use crate::kst::KstTime;
use crate::universe::{ReplaceReason, kst_stamp};
use crate::upstream::is_upstream_down;

pub const FORMAT_VERSION: u32 = 1;
const FOLDER: &str = "sectors";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectorEntry {
    pub market_code: String,
    pub code: String,
    pub name: String,
    pub group: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectorReplacement {
    pub reason: ReplaceReason,
    pub detail: String,
    pub source_date: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectorFile {
    pub format_version: u32,
    pub date: u32,
    pub fetched_at: String,
    pub codes: Vec<String>,
    pub entries: Vec<SectorEntry>,
    pub replaced: Option<SectorReplacement>,
}

#[derive(Debug)]
pub enum SectorStoreError {
    Read { path: PathBuf, cause: String },
    Malformed { path: PathBuf, cause: String },
    Write { path: PathBuf, cause: io::Error },
}

impl std::fmt::Display for SectorStoreError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SectorStoreError::Read { path, cause } | SectorStoreError::Malformed { path, cause } => {
                write!(formatter, "{}를 읽을 수 없습니다: {cause}", path.display())
            }
            SectorStoreError::Write { path, cause } => write!(formatter, "{}를 쓸 수 없습니다: {cause}", path.display()),
        }
    }
}

impl std::error::Error for SectorStoreError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MorningSectors {
    Fresh(SectorFile),
    Fallback { file: SectorFile, reason: ReplaceReason, detail: String },
    Unavailable { reason: ReplaceReason, detail: String },
}

impl MorningSectors {
    pub fn codes(&self) -> &[String] {
        match self {
            MorningSectors::Fresh(file) | MorningSectors::Fallback { file, .. } => &file.codes,
            MorningSectors::Unavailable { .. } => &[],
        }
    }
}

pub fn sectors_path(data_dir: &Path, date: u32) -> PathBuf {
    data_dir.join(FOLDER).join(format!("{date}.json"))
}

fn date_of_file_name(name: &str) -> Option<u32> {
    let digits = name.strip_suffix(".json")?;
    (digits.len() == 8 && digits.bytes().all(|byte| byte.is_ascii_digit())).then(|| digits.parse().ok()).flatten()
}

pub fn read_sectors(data_dir: &Path, date: u32) -> Result<SectorFile, SectorStoreError> {
    let path = sectors_path(data_dir, date);
    let bytes = fs::read(&path).map_err(|error| SectorStoreError::Read { path: path.clone(), cause: error.to_string() })?;
    let file: SectorFile = serde_json::from_slice(&bytes).map_err(|error| SectorStoreError::Malformed { path: path.clone(), cause: error.to_string() })?;
    if file.format_version != FORMAT_VERSION {
        return Err(SectorStoreError::Malformed { path, cause: format!("형식 버전 {}은 지원하지 않습니다", file.format_version) });
    }
    if file.codes.is_empty() || file.codes.iter().any(|code| code.trim().is_empty()) {
        return Err(SectorStoreError::Malformed { path, cause: "업종 코드 목록이 비었거나 빈 코드가 있습니다".to_owned() });
    }
    Ok(file)
}

pub fn read_sectors_if_present(data_dir: &Path, date: u32) -> Result<Option<SectorFile>, SectorStoreError> {
    let path = sectors_path(data_dir, date);
    match fs::symlink_metadata(&path) {
        Ok(_) => read_sectors(data_dir, date).map(Some),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(SectorStoreError::Read { path, cause: error.to_string() }),
    }
}

pub fn write_sectors(data_dir: &Path, file: &SectorFile) -> Result<(), SectorStoreError> {
    let path = sectors_path(data_dir, file.date);
    let mut bytes = serde_json::to_vec_pretty(file).expect("업종 코드 파일은 언제나 직렬화된다");
    bytes.push(b'\n');
    write_atomically(&path, &bytes).map_err(|cause| SectorStoreError::Write { path, cause })
}

fn latest_readable_before(data_dir: &Path, date: u32) -> Result<Option<SectorFile>, SectorStoreError> {
    let folder = data_dir.join(FOLDER);
    let entries = match fs::read_dir(&folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(SectorStoreError::Read { path: folder, cause: error.to_string() }),
    };
    let mut candidates: Vec<u32> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().to_str().and_then(date_of_file_name))
        .filter(|candidate| *candidate < date)
        .collect();
    candidates.sort_unstable_by(|a, b| b.cmp(a));
    for candidate in candidates {
        match read_sectors(data_dir, candidate) {
            Ok(file) => return Ok(Some(file)),
            Err(error @ SectorStoreError::Read { .. }) => return Err(error),
            Err(error) => tracing::warn!(date = candidate, %error, "읽을 수 없는 이전 업종 코드 파일을 건너뜁니다"),
        }
    }
    Ok(None)
}

fn fetch_error(error: KiwoomError) -> (ReplaceReason, String) {
    if is_upstream_down(&error) {
        return (ReplaceReason::UpstreamDown, "조회 원천이 응답하지 않았습니다".to_owned());
    }
    (ReplaceReason::FetchFailed, format!("조회가 실패했습니다: {error}"))
}

pub async fn fetch_sector_entries(rest: &KiwoomRest, priority: Priority) -> Result<(Vec<String>, Vec<SectorEntry>), (ReplaceReason, String)> {
    let mut by_code: BTreeMap<String, SectorEntry> = BTreeMap::new();
    for market in [SectorCodeList::KOSPI, SectorCodeList::KOSDAQ, SectorCodeList::KOSPI200] {
        let mut cursor: Option<ContKey> = None;
        let mut seen_cursors: HashSet<String> = HashSet::new();
        let mut market_codes: BTreeSet<String> = BTreeSet::new();
        for _ in 0..MAX_LIST_PAGES {
            let page = rest.call(&market, cursor.as_ref(), priority, MergeScope::default()).await.map_err(fetch_error)?;
            for row in page.body.list {
                let code = row.code.trim();
                if code.is_empty() {
                    continue;
                }
                let code = code.to_owned();
                market_codes.insert(code.clone());
                by_code.entry(code.clone()).or_insert_with(|| SectorEntry {
                    market_code: row.market_code.trim().to_owned(),
                    code,
                    name: row.name.trim().to_owned(),
                    group: row.group.trim().to_owned(),
                });
            }
            if page.continues_without_key {
                return Err((ReplaceReason::CutOff, format!("ka10101(mrkt_tp={}) 연속조회 키가 비어 있습니다", market.market_type())));
            }
            match page.next {
                Some(next) if seen_cursors.insert(next.as_str().to_owned()) => cursor = Some(next),
                Some(_) => {
                    return Err((ReplaceReason::CutOff, format!("ka10101(mrkt_tp={}) 연속조회 키가 반복됐습니다", market.market_type())));
                }
                None => {
                    cursor = None;
                    break;
                }
            }
        }
        if cursor.is_some() {
            return Err((
                ReplaceReason::CutOff,
                format!("ka10101(mrkt_tp={}) 연속조회가 쪽 수 상한({MAX_LIST_PAGES})에 닿았습니다", market.market_type()),
            ));
        }
        if market_codes.is_empty() {
            return Err((ReplaceReason::Empty, format!("ka10101(mrkt_tp={}) 응답에 업종 코드가 없습니다", market.market_type())));
        }
    }
    let codes: Vec<String> = by_code.keys().cloned().collect();
    let entries: Vec<SectorEntry> = by_code.into_values().collect();
    Ok((codes, entries))
}

pub async fn collect_morning_sectors(rest: &KiwoomRest, data_dir: &Path, date: u32, fetched_at: KstTime) -> MorningSectors {
    match fetch_sector_entries(rest, Priority::Background).await {
        Ok((codes, entries)) => {
            let file = SectorFile { format_version: FORMAT_VERSION, date, fetched_at: kst_stamp(fetched_at), codes, entries, replaced: None };
            if let Err(error) = write_sectors(data_dir, &file) {
                tracing::warn!(date, %error, "업종 코드 파일을 쓰지 못했습니다");
            }
            MorningSectors::Fresh(file)
        }
        Err((reason, detail)) => carry_previous_sectors(data_dir, date, fetched_at, reason, detail),
    }
}

pub fn carry_previous_sectors(data_dir: &Path, date: u32, fetched_at: KstTime, reason: ReplaceReason, detail: String) -> MorningSectors {
    if let Ok(Some(existing)) = read_sectors_if_present(data_dir, date) {
        return MorningSectors::Fallback { file: existing, reason, detail };
    }
    let previous = match latest_readable_before(data_dir, date) {
        Ok(Some(previous)) => previous,
        Ok(None) => return MorningSectors::Unavailable { reason, detail },
        Err(error) => {
            return MorningSectors::Unavailable { reason, detail: format!("{detail} (이전 업종 코드 파일 읽기 실패: {error})") };
        }
    };
    let replacement = SectorReplacement { reason, detail: detail.clone(), source_date: previous.date };
    let file = SectorFile {
        format_version: FORMAT_VERSION,
        date,
        fetched_at: kst_stamp(fetched_at),
        codes: previous.codes,
        entries: previous.entries,
        replaced: Some(replacement),
    };
    if let Err(error) = write_sectors(data_dir, &file) {
        tracing::warn!(date, %error, "대체 업종 코드 파일을 쓰지 못했습니다");
    }
    MorningSectors::Fallback { file, reason, detail }
}
