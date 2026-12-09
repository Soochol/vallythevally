use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use domain::{KstDate, KstTime};
use serde::{Deserialize, Serialize};

use super::samples::{Sample, SampleBook, SampleValue};
use super::session::{futures_closing_sample_from, is_futures_close_confirm_window, observation_day};
use crate::api;
use crate::market_source::IndexFutures;

pub const FUTURES_DAYS_FOLDER: &str = "market-futures-days";
pub const FUTURES_DAYS_FILE: &str = "days.jsonl";
pub const MAX_RETAINED_DAYS: usize = 120;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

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

pub fn ledger_path(root: &Path) -> PathBuf {
    root.join(FUTURES_DAYS_FOLDER).join(FUTURES_DAYS_FILE)
}

pub fn parse_records(text: &str) -> (Vec<FuturesDayRecord>, u64) {
    let mut errors = 0_u64;
    let finished = if text.is_empty() || text.ends_with('\n') {
        text.len()
    } else {
        errors += 1;
        text.rfind('\n').map_or(0, |end| end + 1)
    };
    let mut by_key: BTreeMap<(api::KstDate, u8), FuturesDayRecord> = BTreeMap::new();
    for line in text[..finished].lines().filter(|line| !line.trim().is_empty()) {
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
    write_atomic(path, &kept)?;
    Ok(true)
}

pub fn confirm_futures_day(samples: &SampleBook, root: &Path, mark: KstTime, now: KstTime) {
    if !is_futures_close_confirm_window(mark) {
        return;
    }
    let day = observation_day(now);
    if samples.futures_day_confirmed(day, IndexFutures::Kospi200) {
        return;
    }
    let Some(sample) = samples.latest_futures(now, IndexFutures::Kospi200).filter(|sample| sample.at >= futures_closing_sample_from(day).unix()) else {
        return;
    };
    let Some(record) = FuturesDayRecord::from_sample(day, &sample) else {
        return;
    };
    match record_day(&ledger_path(root), record) {
        Ok(_) => samples.mark_futures_day_confirmed(day, IndexFutures::Kospi200),
        Err(e) => tracing::error!(error = %e, "지수선물 일별 원장을 쓰지 못했습니다"),
    }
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

fn write_atomic(path: &Path, records: &[FuturesDayRecord]) -> std::io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!("{FUTURES_DAYS_FILE}.tmp.{}.{seq}", std::process::id()));
    let mut file = std::fs::File::create(&tmp)?;
    for record in records {
        let line = serde_json::to_string(record).map_err(std::io::Error::other)?;
        file.write_all(line.as_bytes())?;
        file.write_all(b"\n")?;
    }
    file.sync_all()?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::Market;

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

    fn futures_sample(at: KstTime) -> Sample {
        Sample {
            at: at.unix(),
            received_at: at.unix(),
            market: Market::Kospi,
            value: SampleValue::Futures {
                index: IndexFutures::Kospi200,
                individual_million_won: -1,
                foreign_million_won: 2,
                institution_million_won: -1,
                individual_contracts: None,
                foreign_contracts: None,
                institution_contracts: None,
            },
        }
    }

    #[tokio::test]
    async fn confirm_futures_day_ignores_a_sample_taken_before_the_close_and_records_the_first_one_after() {
        let tmp = tempfile::tempdir().unwrap();
        let observed = KstDate::new(2026, 11, 9).unwrap();
        let at = |hour, minute| KstTime::from_kst_civil(observed, domain::TimeOfDay::hms(hour, minute, 0).unwrap());
        let book = SampleBook::default();
        book.open(tmp.path().join("samples"), at(10, 0)).await;
        book.record(at(10, 0), futures_sample(at(10, 0)), book.ticket()).await;

        confirm_futures_day(&book, tmp.path(), at(18, 0), at(18, 0));
        assert!(!book.futures_day_confirmed(observed, IndexFutures::Kospi200));
        assert!(read_records(&ledger_path(tmp.path())).unwrap().is_none());

        book.record(at(15, 45), futures_sample(at(15, 45)), book.ticket()).await;
        confirm_futures_day(&book, tmp.path(), at(16, 9), at(16, 9));
        assert!(!book.futures_day_confirmed(observed, IndexFutures::Kospi200));

        confirm_futures_day(&book, tmp.path(), at(16, 10), at(16, 10));
        assert!(book.futures_day_confirmed(observed, IndexFutures::Kospi200));
        let (rows, _) = read_records(&ledger_path(tmp.path())).unwrap().unwrap();
        assert_eq!((rows.len(), rows[0].closed_at), (1, at(15, 45).unix()));
    }
}
