use std::io;
use std::path::{Path, PathBuf};

use browser_contract::{IntradaySectorReason, IntradaySectorsDay, LeadingSectorsDay};
use domain::KstDate;
use serde::{Deserialize, Serialize};

pub const LEADING_SECTORS_FOLDER: &str = "leading-sectors";
pub const INTRADAY_SECTORS_FOLDER: &str = "leading-sectors-intraday";
pub const SECTOR_ANSWERS_FOLDER: &str = "leading-sectors-answers";
const EXTENSION: &str = "json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SectorAnswer {
    pub sector: String,
    pub reason: IntradaySectorReason,
}

fn dated_path(shared_dir: &Path, folder: &str, date: KstDate) -> PathBuf {
    shared_dir.join(folder).join(format!("{}.{EXTENSION}", date.yyyymmdd()))
}

pub fn day_path(shared_dir: &Path, date: KstDate) -> PathBuf {
    dated_path(shared_dir, LEADING_SECTORS_FOLDER, date)
}

pub fn intraday_path(shared_dir: &Path, date: KstDate) -> PathBuf {
    dated_path(shared_dir, INTRADAY_SECTORS_FOLDER, date)
}

pub fn answers_path(shared_dir: &Path, date: KstDate) -> PathBuf {
    dated_path(shared_dir, SECTOR_ANSWERS_FOLDER, date)
}

pub fn latest_day_path(shared_dir: &Path, today: KstDate) -> io::Result<Option<PathBuf>> {
    latest_dated_path(shared_dir, LEADING_SECTORS_FOLDER, today)
}

pub fn latest_intraday_path(shared_dir: &Path, today: KstDate) -> io::Result<Option<PathBuf>> {
    latest_dated_path(shared_dir, INTRADAY_SECTORS_FOLDER, today)
}

fn latest_dated_path(shared_dir: &Path, folder: &str, today: KstDate) -> io::Result<Option<PathBuf>> {
    let entries = match std::fs::read_dir(shared_dir.join(folder)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut latest: Option<KstDate> = None;
    for entry in entries {
        latest = latest.max(day_of(&entry?.path()).filter(|day| *day <= today));
    }
    Ok(latest.map(|day| dated_path(shared_dir, folder, day)))
}

fn day_of(path: &Path) -> Option<KstDate> {
    if path.extension()? != EXTENSION {
        return None;
    }
    KstDate::parse_yyyymmdd(path.file_stem()?.to_str()?)
}

pub fn read_day(path: &Path) -> io::Result<LeadingSectorsDay> {
    let day: LeadingSectorsDay = serde_json::from_slice(&std::fs::read(path)?).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    if day_of(path) != Some(day.date.0) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("파일 이름과 안의 날짜가 다릅니다: {}", day.date.0)));
    }
    if let Some(sector) = day.sectors.iter().find(|sector| !sector.article.url.starts_with("https://")) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("기사 주소는 https여야 합니다: {}", sector.name)));
    }
    Ok(day)
}

pub fn read_intraday(path: &Path) -> io::Result<IntradaySectorsDay> {
    let day: IntradaySectorsDay = serde_json::from_slice(&std::fs::read(path)?).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    if day_of(path) != Some(day.date.0) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("파일 이름과 안의 날짜가 다릅니다: {}", day.date.0)));
    }
    Ok(day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_latest_day_is_the_newest_dated_file_that_is_not_in_the_future() {
        let dir = tempfile::tempdir().unwrap();
        let today = KstDate::parse_yyyymmdd("20261229").unwrap();
        assert_eq!(latest_day_path(dir.path(), today).unwrap(), None);
        let folder = dir.path().join(LEADING_SECTORS_FOLDER);
        std::fs::create_dir_all(&folder).unwrap();
        for name in ["20261224.json", "20261228.json", "20261230.json", "20261229.json.next", "memo.json"] {
            std::fs::write(folder.join(name), "{}").unwrap();
        }
        assert_eq!(latest_day_path(dir.path(), today).unwrap(), Some(folder.join("20261228.json")));
    }

    #[test]
    fn a_day_whose_date_differs_from_its_file_name_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let body = r#"{"date":"2026-12-28","asOf":1,"sectors":[]}"#;
        let right = dir.path().join("20261228.json");
        let wrong = dir.path().join("20261229.json");
        std::fs::write(&right, body).unwrap();
        std::fs::write(&wrong, body).unwrap();
        assert!(read_day(&right).unwrap().sectors.is_empty());
        assert_eq!(read_day(&wrong).unwrap_err().kind(), io::ErrorKind::InvalidData);
    }
}
