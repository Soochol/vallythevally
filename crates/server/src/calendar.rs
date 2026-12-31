use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use domain::{KstDate, KstTime, SESSION_CLOSE, SESSION_OPEN, TimeOfDay, Weekday};
use serde::Deserialize;

use crate::shared_data::CollectorPaths;

pub const DEFAULT_OPEN_MINUTE: u16 = 9 * 60;
pub const DEFAULT_CLOSE_MINUTE: u16 = 15 * 60 + 30;
const NEW_YEAR_OPEN_MINUTE: u16 = 10 * 60;
const MIN_OPEN_MINUTE: u16 = 30;
const MAX_CLOSE_MINUTE: u16 = 24 * 60 - 31;
const PREMARKET_ENDS_BEFORE_OPEN_MINUTES: u16 = 10;
const CLOSING_AUCTION_MINUTES: u16 = 10;
const AFTER_MARKET_WAIT_MINUTES: u16 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TradingHours {
    open_minute: u16,
    close_minute: u16,
}

impl TradingHours {
    pub const DEFAULT: Self = Self { open_minute: DEFAULT_OPEN_MINUTE, close_minute: DEFAULT_CLOSE_MINUTE };
    const NEW_YEAR: Self = Self { open_minute: NEW_YEAR_OPEN_MINUTE, close_minute: DEFAULT_CLOSE_MINUTE };

    pub fn new(open_minute: u16, close_minute: u16) -> Option<Self> {
        if open_minute < MIN_OPEN_MINUTE || open_minute >= close_minute || close_minute > MAX_CLOSE_MINUTE {
            return None;
        }
        Some(Self { open_minute, close_minute })
    }

    pub const fn open_minute(self) -> u16 {
        self.open_minute
    }

    pub const fn close_minute(self) -> u16 {
        self.close_minute
    }

    pub fn continuous_trading_windows(self) -> Vec<(TimeOfDay, TimeOfDay)> {
        let premarket = (self == Self::DEFAULT).then_some((SESSION_OPEN, minute_hms(self.open_minute - PREMARKET_ENDS_BEFORE_OPEN_MINUTES, 0)));
        let regular = (minute_hms(self.open_minute, 0), minute_hms(self.close_minute - CLOSING_AUCTION_MINUTES, 0));
        let after_market = (minute_hms(self.close_minute + AFTER_MARKET_WAIT_MINUTES, 0), SESSION_CLOSE);
        premarket.into_iter().chain([regular, after_market]).filter(|(opens, closes)| opens < closes).collect()
    }

    pub fn after_hours_window(self, session: crate::api::AfterHoursSession) -> (TimeOfDay, TimeOfDay) {
        match session {
            crate::api::AfterHoursSession::Pre => (minute_hms(self.open_minute - 30, 0), minute_hms(self.open_minute - 20, 59)),
            crate::api::AfterHoursSession::Post => (minute_hms(self.close_minute, 0), minute_hms(self.close_minute + 30, 59)),
        }
    }
}

fn minute_hms(minute_of_day: u16, second: u32) -> TimeOfDay {
    let hour = u32::from(minute_of_day / 60);
    let minute = u32::from(minute_of_day % 60);
    TimeOfDay::hms(hour, minute, second).expect("유효한 시각 범위")
}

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
    #[serde(default)]
    time: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DayOverride {
    closed: bool,
    hours: Option<TradingHours>,
}

fn parse_hhmm(raw: &str) -> Option<u16> {
    let (hour, minute) = raw.split_once(':')?;
    let two_digits = |text: &str| text.len() == 2 && text.bytes().all(|byte| byte.is_ascii_digit());
    if !two_digits(hour) || !two_digits(minute) {
        return None;
    }
    let hour: u16 = hour.parse().ok()?;
    let minute: u16 = minute.parse().ok()?;
    if hour >= 24 || minute >= 60 {
        return None;
    }
    Some(hour * 60 + minute)
}

fn parse_shifted_hours(raw: &str) -> Option<TradingHours> {
    let open_minute = parse_hhmm(raw)?;
    let shift = i32::from(open_minute) - i32::from(DEFAULT_OPEN_MINUTE);
    let close_minute = u16::try_from(i32::from(DEFAULT_CLOSE_MINUTE) + shift).ok()?;
    TradingHours::new(open_minute, close_minute)
}

fn parse_holidays_file(raw: &str, year: i32) -> Option<HashSet<u32>> {
    let file = serde_json::from_str::<CachedHolidaysFile>(raw).ok()?;
    if file.version != 1 || file.year != year || file.holidays.is_empty() {
        return None;
    }
    Some(file.holidays.into_iter().map(|entry| entry.date).collect())
}

fn parse_overrides_file(raw: &str) -> HashMap<u32, DayOverride> {
    let Ok(file) = serde_json::from_str::<CalendarOverridesFile>(raw) else {
        return HashMap::new();
    };
    if file.version != 1 {
        return HashMap::new();
    }
    let mut map = HashMap::new();
    for entry in file.days {
        match entry.kind.as_str() {
            "open" => {
                map.entry(entry.date).or_insert(DayOverride { closed: false, hours: None });
            }
            "closed" => {
                map.entry(entry.date).or_insert(DayOverride { closed: true, hours: None });
            }
            "open_at" => {
                let Some(hours) = entry.time.as_deref().and_then(parse_shifted_hours) else {
                    continue;
                };
                map.entry(entry.date).or_insert(DayOverride { closed: false, hours: Some(hours) });
            }
            _ => {}
        }
    }
    map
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
    overrides: HashMap<PathBuf, (FileStamp, HashMap<u32, DayOverride>)>,
    holidays: HashMap<PathBuf, (FileStamp, i32, Option<HashSet<u32>>)>,
    #[cfg(test)]
    parse_count: usize,
}

impl CalendarFileCache {
    fn load_overrides(&mut self, path: &Path) -> Option<&HashMap<u32, DayOverride>> {
        let Some(stamp) = FileStamp::of(path) else {
            self.overrides.remove(path);
            return None;
        };
        let is_hit = self.overrides.get(path).is_some_and(|(cached_stamp, _)| *cached_stamp == stamp);
        if !is_hit {
            let Ok(raw) = std::fs::read_to_string(path) else {
                self.overrides.remove(path);
                return None;
            };
            #[cfg(test)]
            {
                self.parse_count += 1;
            }
            let parsed = parse_overrides_file(&raw);
            self.overrides.insert(path.to_path_buf(), (stamp, parsed));
        }
        self.overrides.get(path).map(|(_, map)| map)
    }

    fn override_for(&mut self, path: &Path, target: u32) -> Option<DayOverride> {
        self.load_overrides(path).and_then(|map| map.get(&target).copied())
    }

    fn load_holidays(&mut self, path: &Path, year: i32) -> Option<&HashSet<u32>> {
        let Some(stamp) = FileStamp::of(path) else {
            self.holidays.remove(path);
            return None;
        };
        let is_hit = self
            .holidays
            .get(path)
            .is_some_and(|(cached_stamp, cached_year, _)| *cached_stamp == stamp && *cached_year == year);
        if !is_hit {
            let Ok(raw) = std::fs::read_to_string(path) else {
                self.holidays.remove(path);
                return None;
            };
            #[cfg(test)]
            {
                self.parse_count += 1;
            }
            let parsed = parse_holidays_file(&raw, year);
            self.holidays.insert(path.to_path_buf(), (stamp, year, parsed));
        }
        self.holidays.get(path).and_then(|(_, _, dates)| dates.as_ref())
    }

    fn holiday_for(&mut self, path: &Path, year: i32, target: u32) -> bool {
        self.load_holidays(path, year).is_some_and(|dates| dates.contains(&target))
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

fn is_holiday_in_dirs(guard: &mut CalendarFileCache, dirs: &[PathBuf], date: KstDate) -> bool {
    let year = date.year();
    let target = date_yyyymmdd_u32(date);
    dirs.iter().any(|dir| guard.holiday_for(&dir.join(format!("holidays-{year}.json")), year, target))
}

fn override_in_dirs(guard: &mut CalendarFileCache, dirs: &[PathBuf], date: KstDate) -> Option<DayOverride> {
    let target = date_yyyymmdd_u32(date);
    dirs.iter().find_map(|dir| guard.override_for(&dir.join("overrides.json"), target))
}

fn is_closed_in_dirs(guard: &mut CalendarFileCache, dirs: &[PathBuf], date: KstDate) -> Option<bool> {
    if let Some(ov) = override_in_dirs(guard, dirs, date) {
        return Some(ov.closed);
    }
    if is_holiday_in_dirs(guard, dirs, date) || is_year_end_closure_in_dirs(guard, dirs, date) {
        return Some(true);
    }
    None
}

fn is_year_end_closure_in_dirs(guard: &mut CalendarFileCache, dirs: &[PathBuf], date: KstDate) -> bool {
    if date.month() != 12 {
        return false;
    }
    let jan1_in_holidays = KstDate::new(date.year(), 1, 1).is_some_and(|jan1| is_holiday_in_dirs(guard, dirs, jan1));
    year_end_closure(date.year(), jan1_in_holidays, |day| match day {
        ClosureCheck::Holiday(day) => is_holiday_in_dirs(guard, dirs, day),
        ClosureCheck::ClosedOverride(day) => override_in_dirs(guard, dirs, day).is_some_and(|ov| ov.closed),
    }) == Some(date)
}

fn is_trading_day_in_dirs(guard: &mut CalendarFileCache, dirs: &[PathBuf], date: KstDate) -> bool {
    match is_closed_in_dirs(guard, dirs, date) {
        Some(closed) => !closed,
        None => is_weekday(date),
    }
}

enum ClosureCheck {
    Holiday(KstDate),
    ClosedOverride(KstDate),
}

fn year_end_closure(year: i32, jan1_in_holidays: bool, mut is_closed: impl FnMut(ClosureCheck) -> bool) -> Option<KstDate> {
    if !jan1_in_holidays {
        return None;
    }
    let year_end = KstDate::new(year, 12, 31)?;
    (1..=31).rev().filter_map(|day| KstDate::new(year, 12, day)).find(|&day| {
        is_weekday(day) && !is_closed(ClosureCheck::Holiday(day)) && (day == year_end || !is_closed(ClosureCheck::ClosedOverride(day)))
    })
}

fn first_trading_day_of_january(year: i32, jan1_in_holidays: bool, mut is_trading_day: impl FnMut(KstDate) -> bool) -> Option<KstDate> {
    if !jan1_in_holidays {
        return None;
    }
    let jan1 = KstDate::new(year, 1, 1)?;
    if is_trading_day(jan1) {
        return None;
    }
    (2..=31).filter_map(|day| KstDate::new(year, 1, day)).find(|&date| is_trading_day(date))
}

pub fn is_closed_by_calendar_files(paths: &CollectorPaths, date: KstDate) -> Option<bool> {
    if paths.hoga_dir().is_none() && paths.shared_dir().is_none() {
        return None;
    }
    let dirs = calendar_dirs(paths);
    if dirs.is_empty() {
        return None;
    }
    let mut guard = cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    is_closed_in_dirs(&mut guard, &dirs, date)
}

pub fn trading_hours_for(paths: &CollectorPaths, date: KstDate) -> TradingHours {
    if paths.hoga_dir().is_none() && paths.shared_dir().is_none() {
        return TradingHours::DEFAULT;
    }
    let dirs = calendar_dirs(paths);
    if dirs.is_empty() {
        return TradingHours::DEFAULT;
    }
    let target = date_yyyymmdd_u32(date);
    let mut guard = cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    for dir in &dirs {
        let path = dir.join("overrides.json");
        if let Some(ov) = guard.override_for(&path, target) {
            if ov.closed {
                return TradingHours::DEFAULT;
            }
            if let Some(hours) = ov.hours {
                return hours;
            }
            break;
        }
    }
    if date.month() == 1 {
        let jan1_in_holidays = KstDate::new(date.year(), 1, 1).is_some_and(|jan1| is_holiday_in_dirs(&mut guard, &dirs, jan1));
        if first_trading_day_of_january(date.year(), jan1_in_holidays, |d| is_trading_day_in_dirs(&mut guard, &dirs, d)) == Some(date) {
            return TradingHours::NEW_YEAR;
        }
    }
    TradingHours::DEFAULT
}

pub async fn trading_hours_async(paths: CollectorPaths, date: KstDate) -> TradingHours {
    if paths.hoga_dir().is_none() && paths.shared_dir().is_none() {
        return TradingHours::DEFAULT;
    }
    tokio::task::spawn_blocking(move || trading_hours_for(&paths, date))
        .await
        .unwrap_or(TradingHours::DEFAULT)
}

#[derive(Default)]
pub struct TradingDayCalendar {
    overrides: HashMap<u32, DayOverride>,
    holidays: HashSet<u32>,
    new_year_holiday_years: HashSet<i32>,
}

impl TradingDayCalendar {
    pub fn load(paths: &CollectorPaths, years: impl IntoIterator<Item = i32>) -> Self {
        let dirs = calendar_dirs(paths);
        if dirs.is_empty() {
            return Self::default();
        }
        let mut guard = cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut overrides = HashMap::new();
        for dir in &dirs {
            let path = dir.join("overrides.json");
            let Some(map) = guard.load_overrides(&path) else { continue };
            for (&date, &ov) in map {
                overrides.entry(date).or_insert(ov);
            }
        }
        let unique_years: HashSet<i32> = years.into_iter().collect();
        let mut holidays = HashSet::new();
        let mut new_year_holiday_years = HashSet::new();
        for year in unique_years {
            let jan1 = KstDate::new(year, 1, 1).map(date_yyyymmdd_u32);
            for dir in &dirs {
                let path = dir.join(format!("holidays-{year}.json"));
                let Some(dates) = guard.load_holidays(&path, year) else { continue };
                if jan1.is_some_and(|d| dates.contains(&d)) {
                    new_year_holiday_years.insert(year);
                }
                holidays.extend(dates.iter().copied());
            }
        }
        let year_end_closures: Vec<u32> = new_year_holiday_years
            .iter()
            .filter_map(|&year| {
                year_end_closure(year, true, |check| match check {
                    ClosureCheck::Holiday(day) => holidays.contains(&date_yyyymmdd_u32(day)),
                    ClosureCheck::ClosedOverride(day) => overrides.get(&date_yyyymmdd_u32(day)).is_some_and(|ov: &DayOverride| ov.closed),
                })
            })
            .map(date_yyyymmdd_u32)
            .collect();
        holidays.extend(year_end_closures);
        Self { overrides, holidays, new_year_holiday_years }
    }

    pub fn is_trading_day(&self, date: KstDate) -> bool {
        let target = date_yyyymmdd_u32(date);
        if let Some(&ov) = self.overrides.get(&target) {
            return !ov.closed;
        }
        if self.holidays.contains(&target) {
            return false;
        }
        is_weekday(date)
    }

    pub fn trading_hours(&self, date: KstDate) -> TradingHours {
        let target = date_yyyymmdd_u32(date);
        if let Some(&ov) = self.overrides.get(&target) {
            if ov.closed {
                return TradingHours::DEFAULT;
            }
            if let Some(hours) = ov.hours {
                return hours;
            }
        }
        if date.month() == 1
            && first_trading_day_of_january(date.year(), self.new_year_holiday_years.contains(&date.year()), |d| self.is_trading_day(d)) == Some(date)
        {
            return TradingHours::NEW_YEAR;
        }
        TradingHours::DEFAULT
    }

    pub fn snapshot_days(&self) -> (Vec<String>, Vec<String>) {
        let mut closed: Vec<u32> = self.holidays.iter().copied().collect();
        let mut open = Vec::new();
        for (&date, &ov) in &self.overrides {
            if ov.closed {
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

    pub fn snapshot_trading_hours(&self) -> Vec<crate::api::TradingHoursOverride> {
        let mut by_date: HashMap<u32, TradingHours> = HashMap::new();
        for (&raw_date, &ov) in &self.overrides {
            let Some(hours) = ov.hours else { continue };
            let Some(date) = parse_yyyymmdd_u32(raw_date) else { continue };
            if self.is_trading_day(date) && hours != TradingHours::DEFAULT {
                by_date.insert(raw_date, hours);
            }
        }
        for &year in &self.new_year_holiday_years {
            if let Some(first) = first_trading_day_of_january(year, true, |d| self.is_trading_day(d)) {
                let raw_date = date_yyyymmdd_u32(first);
                if self.overrides.get(&raw_date).and_then(|ov| ov.hours).is_none() {
                    by_date.insert(raw_date, TradingHours::NEW_YEAR);
                }
            }
        }
        let mut entries: Vec<(u32, TradingHours)> = by_date.into_iter().collect();
        entries.sort_unstable_by_key(|(date, _)| *date);
        entries
            .into_iter()
            .map(|(date, hours)| crate::api::TradingHoursOverride {
                date: format!("{date:08}"),
                open_minute: hours.open_minute(),
                close_minute: hours.close_minute(),
            })
            .collect()
    }
}

pub fn is_trading_day(paths: &CollectorPaths, date: KstDate) -> bool {
    match is_closed_by_calendar_files(paths, date) {
        Some(closed) => !closed,
        None => is_weekday(date),
    }
}

const RECENT_DAYS_LOOKBACK: i64 = 60;
const FIRST_TRADES_AT: TimeOfDay = match TimeOfDay::hms(8, 0, 0) {
    Some(time) => time,
    None => panic!("08:00:00은 올바른 시각이다"),
};

pub async fn recent_trading_days_async(paths: CollectorPaths, until: KstDate, count: usize) -> Vec<KstDate> {
    let weekdays = move |open: &dyn Fn(KstDate) -> bool| (0..RECENT_DAYS_LOOKBACK).map(|back| until.add_days(-back)).filter(|&day| open(day)).take(count).collect::<Vec<_>>();
    tokio::task::spawn_blocking(move || weekdays(&|day| is_trading_day(&paths, day))).await.unwrap_or_else(|_| weekdays(&is_weekday))
}

pub async fn shown_trading_day(paths: CollectorPaths, now: KstTime) -> KstDate {
    let today = now.kst_date();
    let until = if now.kst_time_of_day() < FIRST_TRADES_AT { today.add_days(-1) } else { today };
    recent_trading_days_async(paths, until, 1).await.first().copied().unwrap_or(today)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalendarSnapshot {
    pub market_closed_today: bool,
    pub closed_days: Option<Vec<String>>,
    pub open_overrides: Option<Vec<String>>,
    pub trading_hours: Option<Vec<crate::api::TradingHoursOverride>>,
}

impl CalendarSnapshot {
    pub fn weekdays_only(date: KstDate) -> Self {
        Self {
            market_closed_today: !is_weekday(date),
            closed_days: None,
            open_overrides: None,
            trading_hours: None,
        }
    }

    pub fn server_mode(self, mode: crate::api::ServerModeKind) -> crate::api::ServerMode {
        crate::api::ServerMode {
            mode,
            market_closed_today: self.market_closed_today,
            closed_days: self.closed_days,
            open_overrides: self.open_overrides,
            trading_hours: self.trading_hours,
            visitor_access: None,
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
            let trading_hours = calendar.snapshot_trading_hours();
            Self {
                market_closed_today: !calendar.is_trading_day(date),
                closed_days: (!closed_days.is_empty()).then_some(closed_days),
                open_overrides: (!open_overrides.is_empty()).then_some(open_overrides),
                trading_hours: (!trading_hours.is_empty()).then_some(trading_hours),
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

    #[tokio::test]
    async fn the_last_trading_day_is_shown_until_trading_begins_again() {
        let shown = |date: KstDate, hour, minute| shown_trading_day(CollectorPaths::default(), crate::clock::kst(date, hour, minute, 0));
        let (friday, saturday, monday) = (day(2026, 11, 27), day(2026, 11, 28), day(2026, 11, 30));
        assert_eq!(shown(friday, 8, 0).await, friday);
        assert_eq!(shown(saturday, 14, 0).await, friday);
        assert_eq!(shown(monday, 7, 59).await, friday);
        assert_eq!(shown(monday, 8, 0).await, monday);
    }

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

    #[tokio::test]
    async fn krx_year_end_closure_is_december_31_or_the_last_trading_day_before_it() {
        let cases: [(i32, &str, &str, KstDate, KstDate); 6] = [
            (2026, "", "", day(2026, 12, 31), day(2026, 12, 30)),
            (2022, "", "", day(2022, 12, 30), day(2022, 12, 29)),
            (2023, "", "", day(2023, 12, 29), day(2023, 12, 28)),
            (2024, r#",{"date":20241231}"#, "", day(2024, 12, 30), day(2024, 12, 27)),
            (2022, "", r#"{"kind":"closed","date":20221230}"#, day(2022, 12, 29), day(2022, 12, 28)),
            (2026, "", r#"{"kind":"closed","date":20261231}"#, day(2026, 12, 31), day(2026, 12, 30)),
        ];
        for (year, more_holidays, overrides, closure, trading_day) in cases {
            let dir = tempfile::tempdir().unwrap();
            let cal = dir.path().join("calendar");
            std::fs::create_dir_all(&cal).unwrap();
            std::fs::write(cal.join(format!("holidays-{year}.json")), format!(r#"{{"version":1,"year":{year},"holidays":[{{"date":{year}0101}}{more_holidays}]}}"#)).unwrap();
            std::fs::write(cal.join("overrides.json"), format!(r#"{{"version":1,"days":[{overrides}]}}"#)).unwrap();
            let paths = CollectorPaths::shared_only(dir.path().to_path_buf());

            assert!(!is_trading_day(&paths, closure), "{closure:?}");
            assert!(is_trading_day(&paths, trading_day), "{trading_day:?}");
            let calendar = TradingDayCalendar::load(&paths, [year]);
            assert!(!calendar.is_trading_day(closure), "{closure:?}");
            assert!(calendar.is_trading_day(trading_day), "{trading_day:?}");
            let snapshot = CalendarSnapshot::load_async(paths, closure).await;
            assert!(snapshot.market_closed_today, "{closure:?}");
            assert!(snapshot.closed_days.unwrap().contains(&format!("{:08}", date_yyyymmdd_u32(closure))), "{closure:?}");
        }
    }

    #[test]
    fn an_open_override_wins_over_the_year_end_closure() {
        let dir = tempfile::tempdir().unwrap();
        let cal = dir.path().join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20260101}]}"#).unwrap();
        std::fs::write(cal.join("overrides.json"), r#"{"version":1,"days":[{"kind":"open","date":20261231}]}"#).unwrap();
        let paths = CollectorPaths::shared_only(dir.path().to_path_buf());

        assert!(is_trading_day(&paths, day(2026, 12, 31)));
        assert!(TradingDayCalendar::load(&paths, [2026]).is_trading_day(day(2026, 12, 31)));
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
        let hours = vec![crate::api::TradingHoursOverride { date: "20261119".to_owned(), open_minute: 600, close_minute: 990 }];
        let snapshot = CalendarSnapshot {
            market_closed_today: true,
            closed_days: Some(vec!["20261225".to_owned()]),
            open_overrides: Some(vec!["20261231".to_owned()]),
            trading_hours: Some(hours.clone()),
        };
        assert_eq!(
            snapshot.server_mode(crate::api::ServerModeKind::Public),
            crate::api::ServerMode {
                mode: crate::api::ServerModeKind::Public,
                market_closed_today: true,
                closed_days: Some(vec!["20261225".to_owned()]),
                open_overrides: Some(vec!["20261231".to_owned()]),
                trading_hours: Some(hours),
                visitor_access: None,
            }
        );
    }

    #[tokio::test]
    async fn open_at_shifts_close_minute_and_surfaces_in_snapshot_and_lookup() {
        let dir = tempfile::tempdir().unwrap();
        let cal = dir.path().join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        std::fs::write(
            cal.join("overrides.json"),
            r#"{"version":1,"days":[{"kind":"open_at","date":20261119,"time":"10:00","reason":"수능"}]}"#,
        )
        .unwrap();
        let paths = CollectorPaths::shared_only(dir.path().to_path_buf());

        let expected = TradingHours::new(600, 990).unwrap();
        assert_eq!(trading_hours_for(&paths, day(2026, 11, 19)), expected);
        assert_eq!(trading_hours_for(&paths, day(2026, 11, 20)), TradingHours::DEFAULT);
        assert!(is_trading_day(&paths, day(2026, 11, 19)));

        let snapshot = CalendarSnapshot::load_async(paths, day(2026, 11, 19)).await;
        assert_eq!(snapshot.open_overrides, Some(vec!["20261119".to_owned()]));
        assert_eq!(
            snapshot.trading_hours,
            Some(vec![crate::api::TradingHoursOverride { date: "20261119".to_owned(), open_minute: 600, close_minute: 990 }])
        );
        let mode = snapshot.server_mode(crate::api::ServerModeKind::Local);
        assert_eq!(
            mode.trading_hours,
            Some(vec![crate::api::TradingHoursOverride { date: "20261119".to_owned(), open_minute: 600, close_minute: 990 }])
        );
    }

    #[tokio::test]
    async fn new_year_first_trading_day_delays_open_only_when_holidays_loaded() {
        let dir = tempfile::tempdir().unwrap();
        let cal = dir.path().join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        let paths = CollectorPaths::shared_only(dir.path().to_path_buf());

        assert_eq!(trading_hours_for(&paths, day(2026, 1, 2)), TradingHours::DEFAULT);
        let before = CalendarSnapshot::load_async(paths.clone(), day(2026, 1, 2)).await;
        assert_eq!(before.trading_hours, None);

        std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20260101}]}"#).unwrap();
        assert_eq!(trading_hours_for(&paths, day(2026, 1, 2)), TradingHours::new(600, 930).unwrap());
        assert_eq!(trading_hours_for(&paths, day(2026, 1, 5)), TradingHours::DEFAULT);

        let after = CalendarSnapshot::load_async(paths, day(2026, 1, 2)).await;
        assert_eq!(
            after.trading_hours,
            Some(vec![crate::api::TradingHoursOverride { date: "20260102".to_owned(), open_minute: 600, close_minute: 930 }])
        );
    }

    #[tokio::test]
    async fn partial_holidays_without_new_years_day_do_not_infer_new_year_delay() {
        let dir = tempfile::tempdir().unwrap();
        let cal = dir.path().join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();
        let paths = CollectorPaths::shared_only(dir.path().to_path_buf());

        assert_eq!(trading_hours_for(&paths, day(2026, 1, 1)), TradingHours::DEFAULT);
        assert_eq!(trading_hours_for(&paths, day(2026, 1, 2)), TradingHours::DEFAULT);

        let snapshot = CalendarSnapshot::load_async(paths, day(2026, 1, 2)).await;
        assert_eq!(snapshot.trading_hours, None);
    }

    #[test]
    fn malformed_open_at_times_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let cal = dir.path().join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        std::fs::write(
            cal.join("overrides.json"),
            r#"{"version":1,"days":[
                {"kind":"open_at","date":20261116,"time":"25:00"},
                {"kind":"open_at","date":20261117,"time":"00:10"},
                {"kind":"open_at","date":20261118,"time":"23:20"},
                {"kind":"open_at","date":20261119,"time":"9:00"},
                {"kind":"open_at","date":20261120}
            ]}"#,
        )
        .unwrap();
        let paths = CollectorPaths::shared_only(dir.path().to_path_buf());

        for d in [day(2026, 11, 16), day(2026, 11, 17), day(2026, 11, 18), day(2026, 11, 19), day(2026, 11, 20)] {
            assert_eq!(trading_hours_for(&paths, d), TradingHours::DEFAULT);
            assert_eq!(is_closed_by_calendar_files(&paths, d), None);
        }
        let calendar = TradingDayCalendar::load(&paths, [2026]);
        assert!(calendar.snapshot_trading_hours().is_empty());
        assert!(calendar.snapshot_days().1.is_empty());
    }

    #[test]
    fn trading_hours_constructor_enforces_after_hours_bounds() {
        assert_eq!(TradingHours::new(MIN_OPEN_MINUTE - 1, DEFAULT_CLOSE_MINUTE), None);
        assert_eq!(TradingHours::new(DEFAULT_OPEN_MINUTE, DEFAULT_OPEN_MINUTE), None);
        assert_eq!(TradingHours::new(DEFAULT_CLOSE_MINUTE, DEFAULT_OPEN_MINUTE), None);
        assert_eq!(TradingHours::new(DEFAULT_OPEN_MINUTE, MAX_CLOSE_MINUTE + 1), None);
        let bounds = TradingHours::new(MIN_OPEN_MINUTE, MAX_CLOSE_MINUTE).unwrap();
        assert_eq!(bounds.open_minute(), MIN_OPEN_MINUTE);
        assert_eq!(bounds.close_minute(), MAX_CLOSE_MINUTE);
        assert_eq!(
            bounds.after_hours_window(crate::api::AfterHoursSession::Pre),
            (TimeOfDay::hms(0, 0, 0).unwrap(), TimeOfDay::hms(0, 10, 59).unwrap())
        );
        assert_eq!(
            bounds.after_hours_window(crate::api::AfterHoursSession::Post),
            (TimeOfDay::hms(23, 29, 0).unwrap(), TimeOfDay::hms(23, 59, 59).unwrap())
        );
    }

    #[tokio::test]
    async fn explicit_default_open_at_overrides_new_year_delay_and_is_omitted_from_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let cal = dir.path().join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20260101}]}"#).unwrap();
        std::fs::write(
            cal.join("overrides.json"),
            r#"{"version":1,"days":[{"kind":"open_at","date":20260102,"time":"09:00"}]}"#,
        )
        .unwrap();
        let paths = CollectorPaths::shared_only(dir.path().to_path_buf());

        assert_eq!(trading_hours_for(&paths, day(2026, 1, 2)), TradingHours::DEFAULT);
        let calendar = TradingDayCalendar::load(&paths, [2026]);
        assert_eq!(calendar.trading_hours(day(2026, 1, 2)), TradingHours::DEFAULT);
        assert!(calendar.snapshot_trading_hours().is_empty());

        let snapshot = CalendarSnapshot::load_async(paths, day(2026, 1, 2)).await;
        assert_eq!(snapshot.trading_hours, None);
    }
}
