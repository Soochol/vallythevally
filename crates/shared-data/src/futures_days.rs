use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use browser_contract::{self as api, IndexFutures};
use domain::KstDate;
use serde::{Deserialize, Serialize};

use super::overview::{Sample, SampleValue};

pub const FUTURES_DAYS_FOLDER: &str = "market-futures-days";
pub const FUTURES_DAYS_FILE: &str = "days.jsonl";
pub const MAX_RETAINED_DAYS: usize = 120;

fn default_index() -> IndexFutures {
    IndexFutures::Kospi200
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FuturesDayRecord {
    pub day: api::KstDate,
    #[serde(default = "default_index")]
    pub index: IndexFutures,
    pub individual_million_won: i64,
    pub foreign_million_won: i64,
    pub institution_million_won: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub individual_contracts: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub foreign_contracts: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub institution_contracts: Option<i64>,
    pub closed_at: i64,
}

impl FuturesDayRecord {
    pub fn from_sample(day: KstDate, sample: &Sample) -> Option<FuturesDayRecord> {
        let SampleValue::Futures {
            index,
            individual_million_won,
            foreign_million_won,
            institution_million_won,
            individual_contracts,
            foreign_contracts,
            institution_contracts,
        } = sample.value
        else {
            return None;
        };
        Some(FuturesDayRecord {
            day: api::KstDate(day),
            index,
            individual_million_won,
            foreign_million_won,
            institution_million_won,
            individual_contracts,
            foreign_contracts,
            institution_contracts,
            closed_at: sample.received_at,
        })
    }
}

impl super::overview::Ledger for FuturesDayRecord {
    const NAME: &'static str = "지수선물";

    fn path(root: &Path) -> PathBuf {
        ledger_path(root)
    }

    fn parse(text: &str) -> (Vec<Self>, u64) {
        parse_records(text)
    }
}

pub fn ledger_path(root: &Path) -> PathBuf {
    root.join(FUTURES_DAYS_FOLDER).join(FUTURES_DAYS_FILE)
}

pub fn parse_records(text: &str) -> (Vec<FuturesDayRecord>, u64) {
    let (finished, mut errors) = super::jsonl::finished_lines(text);
    let mut by_key: BTreeMap<(api::KstDate, u8), FuturesDayRecord> = BTreeMap::new();
    for line in finished.lines().filter(|line| !line.trim().is_empty()) {
        match serde_json::from_str::<FuturesDayRecord>(line) {
            Ok(record) => {
                by_key.entry((record.day, index_order(record.index))).or_insert(record);
            }
            Err(_) => {
                errors += 1;
            }
        }
    }
    (by_key.into_values().collect(), errors)
}

pub fn read_records(path: &Path) -> std::io::Result<Option<(Vec<FuturesDayRecord>, u64)>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(parse_records(&text))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub fn record_day(path: &Path, record: FuturesDayRecord) -> std::io::Result<bool> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut records = match read_records(path)? {
        Some((existing, _)) => existing,
        None => Vec::new(),
    };
    if records.iter().any(|existing| existing.index == record.index && existing.day == record.day) {
        return Ok(false);
    }
    records.push(record);
    let kept = retain_latest_per_index(records, MAX_RETAINED_DAYS);
    super::jsonl::write_atomic(path, &kept)?;
    Ok(true)
}

fn index_order(index: IndexFutures) -> u8 {
    match index {
        IndexFutures::Kospi200 => 0,
        IndexFutures::Kosdaq150 => 1,
    }
}

fn retain_latest_per_index(records: Vec<FuturesDayRecord>, max_days: usize) -> Vec<FuturesDayRecord> {
    let mut grouped: [Vec<FuturesDayRecord>; 2] = [Vec::new(), Vec::new()];
    for record in records {
        grouped[index_order(record.index) as usize].push(record);
    }
    let mut out = Vec::new();
    for mut group in grouped {
        group.sort_by_key(|r| r.day);
        if group.len() > max_days {
            let drop_count = group.len() - max_days;
            group.drain(..drop_count);
        }
        out.extend(group);
    }
    out.sort_by_key(|r| (r.day, index_order(r.index)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(offset: i64) -> KstDate {
        KstDate::new(2026, 1, 1).unwrap().add_days(offset)
    }

    fn record(offset: i64, foreign: i64) -> FuturesDayRecord {
        FuturesDayRecord {
            day: api::KstDate(day(offset)),
            index: IndexFutures::Kospi200,
            individual_million_won: -foreign,
            foreign_million_won: foreign,
            institution_million_won: 0,
            individual_contracts: Some(-foreign / 100),
            foreign_contracts: Some(foreign / 100),
            institution_contracts: Some(0),
            closed_at: 1_790_000_000 + offset * 86_400,
        }
    }

    #[test]
    fn record_day_is_idempotent_and_trims_oldest_past_120_days() {
        let tmp = tempfile::tempdir().unwrap();
        let path = ledger_path(tmp.path());

        assert!(record_day(&path, record(0, 10_000)).unwrap());
        assert!(!record_day(&path, record(0, 99_999)).unwrap());
        let (rows, errors) = read_records(&path).unwrap().unwrap();
        assert_eq!((rows.len(), errors, rows[0].foreign_million_won), (1, 0, 10_000));

        for offset in 1..130 {
            assert!(record_day(&path, record(offset, offset * 1_000)).unwrap());
        }
        let (rows, errors) = read_records(&path).unwrap().unwrap();
        assert_eq!(errors, 0);
        assert_eq!(rows.len(), MAX_RETAINED_DAYS);
        assert_eq!(rows.first().unwrap().day.0, day(10));
        assert_eq!(rows.last().unwrap().day.0, day(129));
    }

    #[test]
    fn parse_records_skips_corrupt_or_truncated_trailing_lines() {
        let first = serde_json::to_string(&record(1, 50_000)).unwrap();
        let second = serde_json::to_string(&record(2, -30_000)).unwrap();
        let text = format!("{first}\nnot-json\n{second}\n{{\"day\":\"2026-01-04\",\"index\":\"kospi200\"");
        let (rows, errors) = parse_records(&text);
        assert_eq!(rows.len(), 2);
        assert_eq!(errors, 2);
        assert_eq!(rows[0].day.0, day(1));
        assert_eq!(rows[1].day.0, day(2));
    }
}
