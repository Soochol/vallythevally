use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use domain::{KstDate, Weekday};
use serde::Deserialize;

use crate::shared_data::CollectorPaths;

#[derive(Deserialize)]
struct CachedHolidaysFile {
    version: u32,
    year: i32,
    holidays: Vec<CachedHolidayEntry>,
}

#[derive(Deserialize)]
struct CachedHolidayEntry {
    date: u32,
}

#[derive(Deserialize)]
struct CalendarOverridesFile {
    version: u32,
    days: Vec<CalendarOverrideEntry>,
}

#[derive(Deserialize)]
struct CalendarOverrideEntry {
    kind: String,
    date: u32,
}

pub fn date_yyyymmdd_u32(date: KstDate) -> u32 {
    date.year().cast_unsigned() * 10_000 + u32::from(date.month()) * 100 + u32::from(date.day())
}

pub fn parse_yyyymmdd_u32(value: u32) -> Option<KstDate> {
    let year = i32::try_from(value / 10_000).ok()?;
    let month = u8::try_from((value / 100) % 100).ok()?;
    let day = u8::try_from(value % 100).ok()?;
    KstDate::new(year, month, day)
}

fn calendar_dirs(paths: &CollectorPaths) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut push = |candidate: PathBuf| {
        if !dirs.contains(&candidate) && candidate.is_dir() {
            dirs.push(candidate);
        }
    };
    if let Some(hoga_dir) = paths.hoga_dir() {
        push(hoga_dir.join("calendar"));
        if let Some(parent) = hoga_dir.parent() {
            push(parent.join("calendar"));
        }
    }
    if let Some(shared_dir) = paths.shared_dir() {
        push(shared_dir.join("calendar"));
        if let Some(parent) = shared_dir.parent() {
            push(parent.join("calendar"));
        }
    }
    dirs
}

pub fn is_closed_by_calendar_files(paths: &CollectorPaths, date: KstDate) -> Option<bool> {
    let target = date_yyyymmdd_u32(date);
    let year = date.year();
    let dirs = calendar_dirs(paths);
    for dir in &dirs {
        let path = dir.join("overrides.json");
        let Ok(raw) = std::fs::read_to_string(&path) else { continue };
        let Ok(file) = serde_json::from_str::<CalendarOverridesFile>(&raw) else { continue };
        if file.version != 1 {
            continue;
        }
        if let Some(entry) = file.days.iter().find(|entry| entry.date == target) {
            if entry.kind == "open" {
                return Some(false);
            }
            if entry.kind == "closed" {
                return Some(true);
            }
        }
    }
    for dir in &dirs {
        let path = dir.join(format!("holidays-{year}.json"));
        let Ok(raw) = std::fs::read_to_string(&path) else { continue };
        let Ok(file) = serde_json::from_str::<CachedHolidaysFile>(&raw) else { continue };
        if file.version != 1 || file.year != year || file.holidays.is_empty() {
            continue;
        }
        if file.holidays.iter().any(|entry| entry.date == target) {
            return Some(true);
        }
    }
    None
}

pub struct TradingDayCalendar {
    overrides: HashMap<u32, bool>,
    holidays: HashSet<u32>,
}

impl TradingDayCalendar {
    pub fn load(paths: &CollectorPaths, years: impl IntoIterator<Item = i32>) -> Self {
        let dirs = calendar_dirs(paths);
        let mut overrides = HashMap::new();
        for dir in &dirs {
            let path = dir.join("overrides.json");
            let Ok(raw) = std::fs::read_to_string(&path) else { continue };
            let Ok(file) = serde_json::from_str::<CalendarOverridesFile>(&raw) else { continue };
            if file.version != 1 {
                continue;
            }
            for entry in file.days {
                if entry.kind == "open" {
                    overrides.entry(entry.date).or_insert(false);
                } else if entry.kind == "closed" {
                    overrides.entry(entry.date).or_insert(true);
                }
            }
        }
        let unique_years: HashSet<i32> = years.into_iter().collect();
        let mut holidays = HashSet::new();
        for year in unique_years {
            for dir in &dirs {
                let path = dir.join(format!("holidays-{year}.json"));
                let Ok(raw) = std::fs::read_to_string(&path) else { continue };
                let Ok(file) = serde_json::from_str::<CachedHolidaysFile>(&raw) else { continue };
                if file.version != 1 || file.year != year || file.holidays.is_empty() {
                    continue;
                }
                for entry in file.holidays {
                    holidays.insert(entry.date);
                }
            }
        }
        Self { overrides, holidays }
    }

    pub fn is_trading_day(&self, date: KstDate) -> bool {
        let target = date_yyyymmdd_u32(date);
        if let Some(&closed) = self.overrides.get(&target) {
            return !closed;
        }
        if self.holidays.contains(&target) {
            return false;
        }
        !matches!(date.weekday(), Weekday::Sat | Weekday::Sun)
    }
}

pub fn is_trading_day(paths: &CollectorPaths, date: KstDate) -> bool {
    match is_closed_by_calendar_files(paths, date) {
        Some(closed) => !closed,
        None => !matches!(date.weekday(), Weekday::Sat | Weekday::Sun),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    #[test]
    fn calendar_files_override_and_fall_back_to_weekends() {
        let dir = tempfile::tempdir().unwrap();
        let cal = dir.path().join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        let paths = CollectorPaths::shared_only(dir.path().to_path_buf());

        assert!(is_trading_day(&paths, day(2026, 12, 25)));
        assert!(!is_trading_day(&paths, day(2026, 12, 26)));

        std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261225}]}"#).unwrap();
        assert_eq!(is_closed_by_calendar_files(&paths, day(2026, 12, 25)), Some(true));
        assert!(!is_trading_day(&paths, day(2026, 12, 25)));

        std::fs::write(cal.join("overrides.json"), r#"{"version":1,"days":[{"kind":"open","date":20261225},{"kind":"closed","date":20261231}]}"#).unwrap();
        assert_eq!(is_closed_by_calendar_files(&paths, day(2026, 12, 25)), Some(false));
        assert!(is_trading_day(&paths, day(2026, 12, 25)));
        assert_eq!(is_closed_by_calendar_files(&paths, day(2026, 12, 31)), Some(true));
        assert!(!is_trading_day(&paths, day(2026, 12, 31)));
    }
}
