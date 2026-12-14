use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    modified: Option<SystemTime>,
    len: u64,
    #[cfg(unix)]
    ino: u64,
    #[cfg(unix)]
    ctime: i64,
    #[cfg(unix)]
    ctime_nsec: i64,
}

impl FileStamp {
    fn of(path: &Path) -> Option<FileStamp> {
        let meta = std::fs::metadata(path).ok()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Some(FileStamp {
                modified: meta.modified().ok(),
                len: meta.len(),
                ino: meta.ino(),
                ctime: meta.ctime(),
                ctime_nsec: meta.ctime_nsec(),
            })
        }
        #[cfg(not(unix))]
        {
            Some(FileStamp { modified: meta.modified().ok(), len: meta.len() })
        }
    }
}

#[derive(Default)]
struct CalendarFileCache {
    overrides: HashMap<PathBuf, (FileStamp, HashMap<u32, bool>)>,
    holidays: HashMap<PathBuf, (FileStamp, i32, HashSet<u32>)>,
    #[cfg(test)]
    parse_count: usize,
}

impl CalendarFileCache {
    fn override_for(&mut self, path: &Path, target: u32) -> Option<bool> {
        let Some(stamp) = FileStamp::of(path) else {
            self.overrides.remove(path);
            return None;
        };
        if let Some((cached_stamp, map)) = self.overrides.get(path)
            && *cached_stamp == stamp
        {
            return map.get(&target).copied();
        }
        let Ok(raw) = std::fs::read_to_string(path) else {
            self.overrides.remove(path);
            return None;
        };
        #[cfg(test)]
        {
            self.parse_count += 1;
        }
        let parsed = match serde_json::from_str::<CalendarOverridesFile>(&raw) {
            Ok(file) if file.version == 1 => {
                let mut map = HashMap::new();
                for entry in file.days {
                    if entry.kind == "open" {
                        map.entry(entry.date).or_insert(false);
                    } else if entry.kind == "closed" {
                        map.entry(entry.date).or_insert(true);
                    }
                }
                map
            }
            _ => HashMap::new(),
        };
        let answer = parsed.get(&target).copied();
        self.overrides.insert(path.to_path_buf(), (stamp, parsed));
        answer
    }

    fn holiday_for(&mut self, path: &Path, year: i32, target: u32) -> bool {
        let Some(stamp) = FileStamp::of(path) else {
            self.holidays.remove(path);
            return false;
        };
        if let Some((cached_stamp, cached_year, dates)) = self.holidays.get(path)
            && *cached_stamp == stamp
            && *cached_year == year
        {
            return dates.contains(&target);
        }
        let Ok(raw) = std::fs::read_to_string(path) else {
            self.holidays.remove(path);
            return false;
        };
        #[cfg(test)]
        {
            self.parse_count += 1;
        }
        let parsed = match serde_json::from_str::<CachedHolidaysFile>(&raw) {
            Ok(file) if file.version == 1 && file.year == year && !file.holidays.is_empty() => {
                file.holidays.into_iter().map(|entry| entry.date).collect()
            }
            _ => HashSet::new(),
        };
        let answer = parsed.contains(&target);
        self.holidays.insert(path.to_path_buf(), (stamp, year, parsed));
        answer
    }
}

fn cache() -> &'static Mutex<CalendarFileCache> {
    static CACHE: OnceLock<Mutex<CalendarFileCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(CalendarFileCache::default()))
}

pub fn is_weekday(date: KstDate) -> bool {
    !matches!(date.weekday(), Weekday::Sat | Weekday::Sun)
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
    if paths.hoga_dir().is_none() && paths.shared_dir().is_none() {
        return None;
    }
    let target = date_yyyymmdd_u32(date);
    let year = date.year();
    let dirs = calendar_dirs(paths);
    if dirs.is_empty() {
        return None;
    }
    let mut guard = cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    for dir in &dirs {
        let path = dir.join("overrides.json");
        if let Some(closed) = guard.override_for(&path, target) {
            return Some(closed);
        }
    }
    for dir in &dirs {
        let path = dir.join(format!("holidays-{year}.json"));
        if guard.holiday_for(&path, year, target) {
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

    pub fn snapshot_days(&self) -> (Vec<String>, Vec<String>) {
        let mut closed: Vec<u32> = self.holidays.iter().copied().collect();
        let mut open = Vec::new();
        for (&date, &is_closed) in &self.overrides {
            if is_closed {
                closed.push(date);
            } else {
                open.push(date);
            }
        }
        closed.sort_unstable();
        closed.dedup();
        open.sort_unstable();
        open.dedup();
        let format = |date: u32| format!("{date:08}");
        (closed.into_iter().map(format).collect(), open.into_iter().map(format).collect())
    }
}

pub fn is_trading_day(paths: &CollectorPaths, date: KstDate) -> bool {
    match is_closed_by_calendar_files(paths, date) {
        Some(closed) => !closed,
        None => is_weekday(date),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalendarSnapshot {
    pub market_closed_today: bool,
    pub closed_days: Option<Vec<String>>,
    pub open_overrides: Option<Vec<String>>,
}

impl CalendarSnapshot {
    pub fn weekdays_only(date: KstDate) -> Self {
        Self { market_closed_today: !is_weekday(date), closed_days: None, open_overrides: None }
    }

    pub fn server_mode(self, mode: crate::api::ServerModeKind) -> crate::api::ServerMode {
        crate::api::ServerMode {
            mode,
            market_closed_today: self.market_closed_today,
            closed_days: self.closed_days,
            open_overrides: self.open_overrides,
        }
    }

    pub async fn load_async(paths: CollectorPaths, date: KstDate) -> Self {
        if paths.hoga_dir().is_none() && paths.shared_dir().is_none() {
            return Self::weekdays_only(date);
        }
        let year = date.year();
        tokio::task::spawn_blocking(move || {
            let calendar = TradingDayCalendar::load(&paths, [year - 1, year, year + 1]);
            let (closed_days, open_overrides) = calendar.snapshot_days();
            Self {
                market_closed_today: !calendar.is_trading_day(date),
                closed_days: (!closed_days.is_empty()).then_some(closed_days),
                open_overrides: (!open_overrides.is_empty()).then_some(open_overrides),
            }
        })
        .await
        .unwrap_or_else(|_| Self::weekdays_only(date))
    }
}

pub async fn is_trading_day_async(paths: CollectorPaths, date: KstDate) -> bool {
    if paths.hoga_dir().is_none() && paths.shared_dir().is_none() {
        return is_weekday(date);
    }
    tokio::task::spawn_blocking(move || is_trading_day(&paths, date))
        .await
        .unwrap_or_else(|_| is_weekday(date))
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

    #[test]
    fn calendar_cache_reuses_parsed_files_until_changed_and_reads_hoga_dir() {
        let dir = tempfile::tempdir().unwrap();
        let hoga = dir.path().join("hoga");
        let shared = dir.path().join("shared");
        let cal = hoga.join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        std::fs::create_dir_all(&shared).unwrap();
        let paths = CollectorPaths::new(Some(hoga), Some(shared));
        let holidays_path = cal.join("holidays-2026.json");
        std::fs::write(&holidays_path, r#"{"version":1,"year":2026,"holidays":[{"date":20261111}]}"#).unwrap();

        let mut local = CalendarFileCache::default();
        assert!(local.holiday_for(&holidays_path, 2026, 20261111));
        assert_eq!(local.parse_count, 1);

        assert!(local.holiday_for(&holidays_path, 2026, 20261111));
        assert!(!local.holiday_for(&holidays_path, 2026, 20261112));
        assert_eq!(local.parse_count, 1);

        std::fs::write(&holidays_path, r#"{"version":1,"year":2026,"holidays":[{"date":20261111},{"date":20261112}]}"#).unwrap();
        assert!(local.holiday_for(&holidays_path, 2026, 20261112));
        assert_eq!(local.parse_count, 2);

        assert!(!is_trading_day(&paths, day(2026, 11, 11)));
        assert!(!is_trading_day(&paths, day(2026, 11, 12)));
    }

    #[test]
    fn server_mode_copies_calendar_snapshot_fields() {
        let snapshot = CalendarSnapshot {
            market_closed_today: true,
            closed_days: Some(vec!["20261225".to_owned()]),
            open_overrides: Some(vec!["20261231".to_owned()]),
        };
        assert_eq!(
            snapshot.server_mode(crate::api::ServerModeKind::Public),
            crate::api::ServerMode {
                mode: crate::api::ServerModeKind::Public,
                market_closed_today: true,
                closed_days: Some(vec!["20261225".to_owned()]),
                open_overrides: Some(vec!["20261231".to_owned()]),
            }
        );
    }
}
