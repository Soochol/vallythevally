use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use domain::KstDate;
use shared_data::{
    ClosedMinutePeriod, DataKind, FEED_EXTENSION, FORMAT_VERSION, Header, MinuteBar, MinuteInstrument, MinuteVenue,
    QuoteCell, aggregate_day, aggregate_quote_day, closed_quote_file_name, closed_root, complete_jsonl_prefix,
    encode_day, encode_quote_day,
};

use crate::fs_util::{ArchiveLock, recover_interrupted_dir_swaps, remove_path_if_exists, swap_directory, sync_dir, write_atomically};

pub const CLOSE_AFTER_MS_OF_DAY: u32 = 20 * 60 * 60 * 1000;
pub const MINUTE_JSONL_RETAIN_DAYS: usize = 7;

const REPLACED_SUFFIX: &str = ".old-";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CloseOutcome {
    pub date: u32,
    pub stocks: usize,
    pub bars_m1: usize,
    pub skipped_lines: usize,
    pub skipped_files: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuotePublishOutcome {
    pub date: u32,
    pub stocks: usize,
    pub bars_m1: usize,
    pub files_written: usize,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PruneReport {
    pub removed_period_files: usize,
    pub removed_quote_files: usize,
    pub removed_closed_dirs: usize,
    pub removed_jsonl_dirs: usize,
}

pub fn close_day(shared_dir: &Path, date: u32, written_at: i64) -> io::Result<CloseOutcome> {
    let kst_date = parse_date_u32(date)?;
    let _lock = ArchiveLock::acquire(&closed_root(shared_dir))?;
    close_day_locked(shared_dir, date, kst_date, written_at)
}

pub fn publish_quote_day(
    shared_dir: &Path,
    date: u32,
    cells: &BTreeMap<String, BTreeMap<u16, QuoteCell>>,
    periods: &[ClosedMinutePeriod],
    written_at: i64,
) -> io::Result<QuotePublishOutcome> {
    let kst_date = parse_date_u32(date)?;
    let _lock = ArchiveLock::acquire(&closed_root(shared_dir))?;
    if periods.is_empty() {
        return Ok(QuotePublishOutcome { date, stocks: 0, bars_m1: 0, files_written: 0 });
    }
    let m1 = aggregate_quote_day(kst_date, ClosedMinutePeriod::M1, cells, written_at);
    let stocks = m1.symbols.len();
    let bars_m1 = m1.bar_count();
    if bars_m1 == 0 {
        return Ok(QuotePublishOutcome { date, stocks: 0, bars_m1: 0, files_written: 0 });
    }

    let mut encoded_periods: Vec<(&'static str, Vec<u8>)> = Vec::with_capacity(periods.len());
    for &period in periods {
        let bytes = if period == ClosedMinutePeriod::M1 {
            encode_quote_day(&m1)
        } else {
            let day_quotes = aggregate_quote_day(kst_date, period, cells, written_at);
            encode_quote_day(&day_quotes)
        };
        encoded_periods.push((closed_quote_file_name(period), bytes));
    }

    let date_str = kst_date.yyyymmdd();
    let root = closed_root(shared_dir);
    let published = root.join(&date_str);
    if published.is_dir() {
        for (file_name, bytes) in &encoded_periods {
            write_atomically(&published.join(file_name), bytes)?;
        }
    } else {
        fs::create_dir_all(&root)?;
        let temp_dir = root.join(format!(".{date_str}.quote.tmp-{}", std::process::id()));
        remove_path_if_exists(&temp_dir)?;
        fs::create_dir(&temp_dir)?;
        let write_result = (|| -> io::Result<()> {
            for (file_name, bytes) in &encoded_periods {
                let mut file = File::create(temp_dir.join(file_name))?;
                file.write_all(bytes)?;
                file.sync_all()?;
            }
            sync_dir(&temp_dir)?;
            fs::rename(&temp_dir, &published)?;
            sync_dir(&root)
        })();
        if let Err(error) = write_result {
            let _ = remove_path_if_exists(&temp_dir);
            return Err(error);
        }
    }

    Ok(QuotePublishOutcome { date, stocks, bars_m1, files_written: encoded_periods.len() })
}

pub fn backfill_missing_days(shared_dir: &Path, today: u32, written_at: i64) -> io::Result<usize> {
    let root = closed_root(shared_dir);
    let _lock = ArchiveLock::acquire(&root)?;
    recover_interrupted_dir_swaps(&root, REPLACED_SUFFIX, None)?;
    remove_matching_entries(&root, |name| name.starts_with('.') && name.contains(".tmp-"))?;

    let existing_closed: BTreeSet<u32> = list_date_dirs(&root)?
        .into_iter()
        .filter(|day| has_any_minute_bin_file(&root.join(day.to_string())))
        .collect();
    let minute_root = shared_dir.join(DataKind::Minute.folder());
    let minute_past: BTreeSet<u32> = list_date_dirs(&minute_root)?.into_iter().filter(|&day| day < today).collect();
    if minute_past.is_empty() {
        return Ok(0);
    }

    let union: Vec<u32> = existing_closed.union(&minute_past).copied().collect();
    let window: BTreeSet<u32> = union
        .into_iter()
        .rev()
        .take(ClosedMinutePeriod::MAX_RETAIN_DAYS)
        .collect();
    let missing: Vec<u32> = minute_past
        .into_iter()
        .filter(|day| window.contains(day) && !existing_closed.contains(day))
        .collect();

    let mut closed = 0usize;
    for day in missing {
        let kst_date = match parse_date_u32(day) {
            Ok(date) => date,
            Err(_) => continue,
        };
        match close_day_locked(shared_dir, day, kst_date, written_at) {
            Ok(_) => closed += 1,
            Err(error) => {
                tracing::warn!(%error, date = day, "지난 날짜의 닫힌 분봉을 만들지 못해 건너뜁니다");
            }
        }
    }
    Ok(closed)
}

pub fn prune_archives(shared_dir: &Path, today: u32) -> io::Result<PruneReport> {
    let root = closed_root(shared_dir);
    let _lock = ArchiveLock::acquire(&root)?;
    let mut report = PruneReport::default();
    let closed_dates = list_date_dirs(&root)?;

    for period in ClosedMinutePeriod::ALL {
        let mut with_period: Vec<(u32, PathBuf)> = closed_dates
            .iter()
            .filter_map(|&day| {
                let path = root.join(day.to_string()).join(period.file_name());
                path.is_file().then_some((day, path))
            })
            .collect();
        with_period.sort_by_key(|item| std::cmp::Reverse(item.0));
        for (_, path) in with_period.into_iter().skip(period.retain_days()) {
            match fs::remove_file(&path) {
                Ok(()) => report.removed_period_files += 1,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }

        let mut with_quote: Vec<(u32, PathBuf)> = closed_dates
            .iter()
            .filter_map(|&day| {
                let path = root.join(day.to_string()).join(closed_quote_file_name(period));
                path.is_file().then_some((day, path))
            })
            .collect();
        with_quote.sort_by_key(|item| std::cmp::Reverse(item.0));
        for (_, path) in with_quote.into_iter().skip(period.retain_days()) {
            match fs::remove_file(&path) {
                Ok(()) => report.removed_quote_files += 1,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
    }

    let mut remaining_minute_closed = BTreeSet::new();
    for day in closed_dates {
        let day_dir = root.join(day.to_string());
        let has_minute = has_any_minute_bin_file(&day_dir);
        let has_quote = has_any_quote_bin_file(&day_dir);
        if has_minute {
            remaining_minute_closed.insert(day);
        }
        if !has_minute && !has_quote {
            remove_path_if_exists(&day_dir)?;
            report.removed_closed_dirs += 1;
        }
    }

    let oldest_closed = remaining_minute_closed.first().copied();
    let minute_root = shared_dir.join(DataKind::Minute.folder());
    let mut past_minute_days: Vec<u32> = list_date_dirs(&minute_root)?.into_iter().filter(|&day| day < today).collect();
    past_minute_days.sort_by_key(|day| std::cmp::Reverse(*day));

    let keep_past = MINUTE_JSONL_RETAIN_DAYS.saturating_sub(1);
    for day in past_minute_days.into_iter().skip(keep_past) {
        let is_closed = remaining_minute_closed.contains(&day);
        let beyond_window = remaining_minute_closed.len() >= ClosedMinutePeriod::MAX_RETAIN_DAYS
            && oldest_closed.is_some_and(|oldest| day < oldest);
        if is_closed || beyond_window {
            remove_path_if_exists(&minute_root.join(day.to_string()))?;
            report.removed_jsonl_dirs += 1;
        }
    }

    Ok(report)
}

fn close_day_locked(shared_dir: &Path, date: u32, kst_date: KstDate, written_at: i64) -> io::Result<CloseOutcome> {
    let date_str = kst_date.yyyymmdd();
    let read = read_krx_minute_day(shared_dir, &date_str)?;
    let m1_bars = aggregate_day(kst_date, ClosedMinutePeriod::M1, &read.bars, written_at);
    let stocks = m1_bars.symbols.len();
    let bars_m1 = m1_bars.bar_count();
    if bars_m1 == 0 {
        return Ok(CloseOutcome {
            date,
            stocks: 0,
            bars_m1: 0,
            skipped_lines: read.skipped_lines,
            skipped_files: read.skipped_files,
        });
    }

    let root = closed_root(shared_dir);
    fs::create_dir_all(&root)?;
    let temp_dir = root.join(format!(".{date_str}.tmp-{}", std::process::id()));
    remove_path_if_exists(&temp_dir)?;
    fs::create_dir(&temp_dir)?;

    let write_result = (|| -> io::Result<()> {
        write_period_file(&temp_dir, &m1_bars)?;
        for period in ClosedMinutePeriod::ALL {
            if period == ClosedMinutePeriod::M1 {
                continue;
            }
            let day_bars = aggregate_day(kst_date, period, &read.bars, written_at);
            write_period_file(&temp_dir, &day_bars)?;
        }
        let published = root.join(&date_str);
        if published.is_dir() {
            preserve_quote_sidecars(&published, &temp_dir)?;
        }
        let replaced_prefix = format!("{date_str}{REPLACED_SUFFIX}");
        swap_directory(&temp_dir, &published, &replaced_prefix)?;
        remove_matching_entries(&root, |name| name.starts_with(&replaced_prefix))?;
        Ok(())
    })();

    match write_result {
        Ok(()) => Ok(CloseOutcome {
            date,
            stocks,
            bars_m1,
            skipped_lines: read.skipped_lines,
            skipped_files: read.skipped_files,
        }),
        Err(error) => {
            let _ = remove_path_if_exists(&temp_dir);
            Err(error)
        }
    }
}

fn preserve_quote_sidecars(published: &Path, temp_dir: &Path) -> io::Result<()> {
    for period in ClosedMinutePeriod::ALL {
        let file_name = closed_quote_file_name(period);
        let source = published.join(file_name);
        if !source.is_file() {
            continue;
        }
        let destination = temp_dir.join(file_name);
        if fs::hard_link(&source, &destination).is_err() {
            fs::copy(&source, &destination)?;
            File::open(&destination)?.sync_all()?;
        }
    }
    Ok(())
}

fn write_period_file(temp_dir: &Path, day_bars: &shared_data::ClosedDayBars) -> io::Result<()> {
    let encoded = encode_day(day_bars);
    let mut file = File::create(temp_dir.join(day_bars.period.file_name()))?;
    file.write_all(&encoded)
}

struct ReadMinuteDay {
    bars: BTreeMap<String, BTreeMap<u16, MinuteBar>>,
    skipped_lines: usize,
    skipped_files: usize,
}

struct ReadMinuteFile {
    bars: HashMap<(String, u16), MinuteBar>,
    skipped_lines: usize,
}

fn read_krx_minute_day(shared_dir: &Path, date_str: &str) -> io::Result<ReadMinuteDay> {
    let day_dir = shared_dir.join(DataKind::Minute.folder()).join(date_str);
    let paths = sorted_jsonl_files(&day_dir)?;
    let mut merged: BTreeMap<String, BTreeMap<u16, MinuteBar>> = BTreeMap::new();
    let mut skipped_lines = 0usize;
    let mut skipped_files = 0usize;

    for path in paths {
        match read_krx_minute_file(&path) {
            Some(file) => {
                skipped_lines += file.skipped_lines;
                for ((symbol, minute), bar) in file.bars {
                    let symbol_bars = merged.entry(symbol).or_default();
                    match symbol_bars.get_mut(&minute) {
                        Some(existing) => {
                            if let Some(both) = existing.merged_with(&bar) {
                                *existing = both;
                            }
                        }
                        None => {
                            symbol_bars.insert(minute, bar);
                        }
                    }
                }
            }
            None => skipped_files += 1,
        }
    }

    Ok(ReadMinuteDay { bars: merged, skipped_lines, skipped_files })
}

fn read_krx_minute_file(path: &Path) -> Option<ReadMinuteFile> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => {
            tracing::warn!(%error, path = %path.display(), "분봉 JSONL 파일을 읽지 못해 건너뜁니다");
            return None;
        }
    };
    let complete = complete_jsonl_prefix(&bytes);
    let mut lines = complete.split(|b| *b == b'\n').filter(|line| !line.is_empty());
    let Some(header_line) = lines.next() else {
        tracing::warn!(path = %path.display(), "빈 분봉 파일을 건너뜁니다");
        return None;
    };
    match serde_json::from_slice::<Header>(header_line) {
        Ok(header) if header.format_version == FORMAT_VERSION && header.kind == DataKind::Minute => {}
        Ok(header) => {
            tracing::warn!(
                path = %path.display(),
                version = header.format_version,
                kind = ?header.kind,
                "분봉 파일 머리가 맞지 않아 건너뜁니다"
            );
            return None;
        }
        Err(error) => {
            tracing::warn!(%error, path = %path.display(), "분봉 파일 머리를 읽지 못해 건너뜁니다");
            return None;
        }
    }

    let mut file_latest: HashMap<(String, u16), MinuteBar> = HashMap::new();
    let mut skipped_lines = 0usize;
    for line in lines {
        match serde_json::from_slice::<MinuteBar>(line) {
            Ok(bar) if bar.instrument == MinuteInstrument::Stock && bar.venue == Some(MinuteVenue::Krx) => {
                file_latest.insert((bar.symbol.clone(), bar.minute), bar);
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%error, path = %path.display(), "깨진 분봉 줄을 건너뜁니다");
                skipped_lines += 1;
            }
        }
    }
    Some(ReadMinuteFile { bars: file_latest, skipped_lines })
}

fn sorted_jsonl_files(day_dir: &Path) -> io::Result<Vec<PathBuf>> {
    let entries = match fs::read_dir(day_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let suffix = format!(".{FEED_EXTENSION}");
    let mut items: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries {
        let entry = entry?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else { continue };
        if name.starts_with('.') || !name.ends_with(&suffix) {
            continue;
        }
        if entry.file_type()?.is_file() {
            items.push((name.to_owned(), entry.path()));
        }
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(items.into_iter().map(|(_, path)| path).collect())
}

fn list_date_dirs(parent: &Path) -> io::Result<BTreeSet<u32>> {
    let entries = match fs::read_dir(parent) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(error) => return Err(error),
    };
    let mut dates = BTreeSet::new();
    for entry in entries {
        let entry = entry?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else { continue };
        if KstDate::parse_yyyymmdd(name).is_none() {
            continue;
        }
        let Ok(day) = name.parse::<u32>() else { continue };
        if entry.file_type()?.is_dir() {
            dates.insert(day);
        }
    }
    Ok(dates)
}

fn remove_matching_entries(root: &Path, mut matches: impl FnMut(&str) -> bool) -> io::Result<()> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else { continue };
        if matches(name) {
            remove_path_if_exists(&entry.path())?;
        }
    }
    Ok(())
}

fn has_any_minute_bin_file(day_dir: &Path) -> bool {
    ClosedMinutePeriod::ALL.iter().any(|&period| day_dir.join(period.file_name()).is_file())
}

fn has_any_quote_bin_file(day_dir: &Path) -> bool {
    ClosedMinutePeriod::ALL.iter().any(|&period| day_dir.join(closed_quote_file_name(period)).is_file())
}

fn parse_date_u32(date: u32) -> io::Result<KstDate> {
    KstDate::parse_yyyymmdd(&date.to_string())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, format!("관측일 형식이 올바르지 않습니다: {date}")))
}

#[cfg(test)]
mod tests {
    use std::fs::OpenOptions;

    use shared_data::{
        ClosedBar, FeedWriter, available_closed_quote_days, minute_closed, minute_path, read_closed_quote_day,
    };

    use super::*;

    fn bar(
        symbol: &str,
        instrument: MinuteInstrument,
        venue: Option<MinuteVenue>,
        minute: u16,
        ohlc: [f64; 4],
        flow: (i64, i64),
        secs: (u32, u32),
    ) -> MinuteBar {
        MinuteBar {
            symbol: symbol.to_owned(),
            instrument,
            venue,
            minute,
            open: ohlc[0],
            high: ohlc[1],
            low: ohlc[2],
            close: ohlc[3],
            volume: flow.0,
            value: flow.1,
            trades: 1,
            first_sec: secs.0,
            last_sec: secs.1,
        }
    }

    fn write_jsonl(shared_dir: &Path, date: u32, key: &str, bars: &[MinuteBar], trailing_raw: Option<&str>) {
        let kst_date = KstDate::parse_yyyymmdd(&date.to_string()).unwrap();
        let header = Header::new(DataKind::Minute, kst_date, 1_795_400_000, 1_795_400_000, Vec::new());
        let path = minute_path(shared_dir, &date.to_string(), key);
        let mut writer = FeedWriter::open_at(&path, header).unwrap();
        for item in bars {
            writer.append(item).unwrap();
        }
        writer.sync().unwrap();
        if let Some(raw) = trailing_raw {
            let mut file = OpenOptions::new().append(true).open(&path).unwrap();
            file.write_all(raw.as_bytes()).unwrap();
            file.sync_all().unwrap();
        }
    }

    fn date_u32(date: KstDate) -> u32 {
        date.yyyymmdd().parse().unwrap()
    }

    #[test]
    fn closes_multi_key_jsonl_merging_overwrites_corrupt_lines_and_filtering_for_all_periods() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path();
        let date = 20261123u32;

        write_jsonl(
            shared,
            date,
            "k1",
            &[
                bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0, 70100.0, 69900.0, 70050.0], (5, 350_000), (32401, 32410)),
                bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0, 71000.0, 69900.0, 70500.0], (10, 705_000), (32401, 32425)),
                bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Nxt), 540, [99999.0; 4], (99, 9_999_900), (32401, 32420)),
                bar("001", MinuteInstrument::Index, None, 540, [2650.0; 4], (100, 1_000_000), (32401, 32420)),
            ],
            Some("{corrupt-line\n{\"symbol\":\"truncated"),
        );

        write_jsonl(
            shared,
            date,
            "k2",
            &[
                bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70400.0, 70800.0, 69800.0, 69900.0], (4, 280_000), (32430, 32459)),
                bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 541, [69900.0, 70200.0, 69850.0, 70100.0], (6, 420_000), (32461, 32490)),
                bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Combined), 541, [11111.0; 4], (1, 11_111), (32461, 32490)),
            ],
            None,
        );

        let bad_header_path = minute_path(shared, &date.to_string(), "k3-bad");
        fs::write(&bad_header_path, b"{\"formatVersion\":99,\"kind\":\"minute\"}\n").unwrap();

        let outcome = close_day(shared, date, 1_795_440_000).unwrap();
        assert_eq!(outcome, CloseOutcome { date, stocks: 1, bars_m1: 2, skipped_lines: 1, skipped_files: 1 });

        for period in ClosedMinutePeriod::ALL {
            let loaded = minute_closed::read_period(shared, period).unwrap();
            assert_eq!(loaded.skipped_corrupt, 0);
            assert_eq!(loaded.days.len(), 1);
            assert_eq!(loaded.days[0].symbols, vec!["005930"]);
        }

        let m1 = minute_closed::read_period(shared, ClosedMinutePeriod::M1).unwrap();
        let m1_bars: Vec<ClosedBar> = m1.days[0].stock_bars("005930").collect();
        assert_eq!(
            m1_bars,
            vec![
                ClosedBar { minute: 540, open: 70000, high: 71000, low: 69800, close: 69900, volume: 14, value: 985_000 },
                ClosedBar { minute: 541, open: 69900, high: 70200, low: 69850, close: 70100, volume: 6, value: 420_000 },
            ]
        );

        let m5 = minute_closed::read_period(shared, ClosedMinutePeriod::M5).unwrap();
        let m5_bars: Vec<ClosedBar> = m5.days[0].stock_bars("005930").collect();
        assert_eq!(
            m5_bars,
            vec![ClosedBar { minute: 540, open: 70000, high: 71000, low: 69800, close: 70100, volume: 20, value: 1_405_000 }]
        );
    }

    #[test]
    fn reclosing_a_day_replaces_existing_closed_board_idempotently() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path();
        let date = 20261123u32;

        write_jsonl(
            shared,
            date,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0; 4], (10, 700_000), (32401, 32410))],
            None,
        );
        close_day(shared, date, 100).unwrap();

        write_jsonl(
            shared,
            date,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 541, [71000.0; 4], (20, 1_420_000), (32461, 32470))],
            None,
        );
        close_day(shared, date, 200).unwrap();

        let m1 = minute_closed::read_period(shared, ClosedMinutePeriod::M1).unwrap();
        assert_eq!(m1.days.len(), 1);
        assert_eq!(m1.days[0].written_at, 200);
        assert_eq!(m1.days[0].stock_bars("005930").count(), 2);

        let leftovers: Vec<String> = fs::read_dir(closed_root(shared))
            .unwrap()
            .filter_map(Result::ok)
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|name| name.contains(".tmp-") || name.contains(REPLACED_SUFFIX))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
    }

    fn seed_closed_minute_day(shared: &Path, day: KstDate, written_at: i64) {
        let dir = closed_root(shared).join(day.yyyymmdd());
        fs::create_dir_all(&dir).unwrap();
        let mut per_min = BTreeMap::new();
        per_min.insert(540, bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0; 4], (1, 70_000), (32401, 32402)));
        let bars = BTreeMap::from([("005930".to_owned(), per_min)]);
        for period in ClosedMinutePeriod::ALL {
            let day_bars = aggregate_day(day, period, &bars, written_at);
            fs::write(dir.join(period.file_name()), encode_day(&day_bars)).unwrap();
        }
    }

    fn seed_closed_quote_day(shared: &Path, day: KstDate, cells: &BTreeMap<String, BTreeMap<u16, QuoteCell>>, written_at: i64) {
        let dir = closed_root(shared).join(day.yyyymmdd());
        fs::create_dir_all(&dir).unwrap();
        for period in ClosedMinutePeriod::ALL {
            let day_quotes = aggregate_quote_day(day, period, cells, written_at);
            fs::write(dir.join(closed_quote_file_name(period)), encode_quote_day(&day_quotes)).unwrap();
        }
    }

    #[test]
    fn backfill_closes_missing_past_days_within_111_day_window_and_cleans_stale_temps() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path();
        let start = KstDate::new(2026, 6, 1).unwrap();
        let total_past = 115i64;
        let today = date_u32(start.add_days(total_past));

        for offset in 0..total_past {
            let day = date_u32(start.add_days(offset));
            write_jsonl(
                shared,
                day,
                "k1",
                &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0; 4], (5, 350_000), (32401, 32410))],
                None,
            );
        }
        write_jsonl(
            shared,
            today,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [71000.0; 4], (5, 355_000), (32401, 32410))],
            None,
        );

        let window_start = total_past - ClosedMinutePeriod::MAX_RETAIN_DAYS as i64;
        for offset in (window_start + 2)..(total_past - 3) {
            seed_closed_minute_day(shared, start.add_days(offset), 10);
        }
        let already_closed = date_u32(start.add_days(total_past - 1));
        close_day(shared, already_closed, 10).unwrap();

        let stale_tmp = closed_root(shared).join(".20260701.tmp-99999");
        fs::create_dir_all(&stale_tmp).unwrap();

        let count = backfill_missing_days(shared, today, 500).unwrap();
        assert_eq!(count, 4);
        assert!(!stale_tmp.exists());

        let m60_days = minute_closed::available_days(shared, ClosedMinutePeriod::M60).unwrap();
        assert_eq!(m60_days.len(), ClosedMinutePeriod::MAX_RETAIN_DAYS);
        assert_eq!(m60_days.first().copied(), Some(start.add_days(window_start)));
        assert_eq!(m60_days.last().copied(), Some(start.add_days(total_past - 1)));
        assert_eq!(minute_closed::read_day(shared, start.add_days(window_start), ClosedMinutePeriod::M60).unwrap().unwrap().written_at, 500);
        assert!(!closed_root(shared).join(today.to_string()).exists());
    }

    #[test]
    fn prune_enforces_per_period_retention_and_jsonl_7_day_policy() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path();
        let start = KstDate::new(2026, 6, 1).unwrap();
        let total_days = 113i64;
        let today = date_u32(start.add_days(total_days));

        let ancient_unclosed = date_u32(start.add_days(-2));
        write_jsonl(
            shared,
            ancient_unclosed,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [60000.0; 4], (1, 60_000), (32401, 32402))],
            None,
        );

        for offset in 0..total_days {
            let kst = start.add_days(offset);
            let day = date_u32(kst);
            write_jsonl(
                shared,
                day,
                "k1",
                &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0; 4], (1, 70_000), (32401, 32402))],
                None,
            );
            if offset == 0 {
                close_day(shared, day, 100).unwrap();
            } else {
                seed_closed_minute_day(shared, kst, 100);
            }
        }
        write_jsonl(
            shared,
            today,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [72000.0; 4], (1, 72_000), (32401, 32402))],
            None,
        );

        let unclosed_mid = date_u32(start.add_days(total_days - 10));
        fs::remove_dir_all(closed_root(shared).join(unclosed_mid.to_string())).unwrap();

        let report = prune_archives(shared, today).unwrap();
        assert!(report.removed_period_files > 0);
        assert_eq!(report.removed_closed_dirs, 1);

        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M1).unwrap().len(), 2);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M3).unwrap().len(), 6);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M5).unwrap().len(), 10);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M10).unwrap().len(), 20);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M15).unwrap().len(), 29);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M30).unwrap().len(), 56);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M60).unwrap().len(), 111);

        let minute_root = shared.join(DataKind::Minute.folder());
        assert!(minute_root.join(today.to_string()).is_dir());
        for offset in (total_days - 6)..total_days {
            assert!(minute_root.join(date_u32(start.add_days(offset)).to_string()).is_dir());
        }
        assert!(minute_root.join(unclosed_mid.to_string()).is_dir());
        assert!(!minute_root.join(date_u32(start.add_days(total_days - 7)).to_string()).exists());
        assert!(!minute_root.join(ancient_unclosed.to_string()).exists());
    }

    #[test]
    fn closing_day_without_valid_krx_bars_does_not_create_empty_closed_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path();
        let missing_day = 20261122u32;
        let index_only_day = 20261123u32;

        let missing = close_day(shared, missing_day, 100).unwrap();
        assert_eq!(missing, CloseOutcome { date: missing_day, stocks: 0, bars_m1: 0, skipped_lines: 0, skipped_files: 0 });
        assert!(!closed_root(shared).join(missing_day.to_string()).exists());

        write_jsonl(
            shared,
            index_only_day,
            "k1",
            &[
                bar("001", MinuteInstrument::Index, None, 540, [2650.0; 4], (100, 1_000_000), (32401, 32420)),
                bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Nxt), 540, [70000.0; 4], (5, 350_000), (32401, 32420)),
            ],
            None,
        );
        let non_krx = close_day(shared, index_only_day, 200).unwrap();
        assert_eq!(non_krx, CloseOutcome { date: index_only_day, stocks: 0, bars_m1: 0, skipped_lines: 0, skipped_files: 0 });
        assert!(!closed_root(shared).join(index_only_day.to_string()).exists());
    }

    fn quote_cells(ask_qty: u32, tot_ask: u32) -> BTreeMap<String, BTreeMap<u16, QuoteCell>> {
        let mut per_min = BTreeMap::new();
        per_min.insert(
            540,
            QuoteCell {
                ask_price_won: 70_100,
                ask_qty,
                bid_price_won: 70_000,
                bid_qty: 80,
                tot_ask,
                tot_bid: 300,
            },
        );
        per_min.insert(
            541,
            QuoteCell {
                ask_price_won: 70_200,
                ask_qty: ask_qty + 25,
                bid_price_won: 70_100,
                bid_qty: 60,
                tot_ask: tot_ask + 40,
                tot_bid: 250,
            },
        );
        BTreeMap::from([("005930".to_owned(), per_min)])
    }

    #[test]
    fn quote_sidecars_and_minute_bars_coexist_regardless_of_publish_order() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path();
        let day_quote_first = 20261123u32;
        let day_minute_first = 20261124u32;
        let day_empty = 20261125u32;

        let cells_a = quote_cells(120, 500);
        let outcome_a = publish_quote_day(shared, day_quote_first, &cells_a, &ClosedMinutePeriod::ALL, 111).unwrap();
        assert_eq!(outcome_a, QuotePublishOutcome { date: day_quote_first, stocks: 1, bars_m1: 2, files_written: 7 });

        write_jsonl(
            shared,
            day_quote_first,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0; 4], (10, 700_000), (32401, 32410))],
            None,
        );
        close_day(shared, day_quote_first, 222).unwrap();

        let kst_a = KstDate::parse_yyyymmdd(&day_quote_first.to_string()).unwrap();
        for period in ClosedMinutePeriod::ALL {
            assert!(closed_root(shared).join(day_quote_first.to_string()).join(period.file_name()).is_file());
            let loaded = read_closed_quote_day(shared, kst_a, period).unwrap().unwrap();
            assert_eq!(loaded, aggregate_quote_day(kst_a, period, &cells_a, 111));
        }

        write_jsonl(
            shared,
            day_quote_first,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 541, [70500.0; 4], (20, 1_410_000), (32461, 32470))],
            None,
        );
        close_day(shared, day_quote_first, 333).unwrap();
        let m1_bars = minute_closed::read_day(shared, kst_a, ClosedMinutePeriod::M1).unwrap().unwrap();
        assert_eq!(m1_bars.written_at, 333);
        assert_eq!(m1_bars.stock_bars("005930").count(), 2);
        let m1_quotes = read_closed_quote_day(shared, kst_a, ClosedMinutePeriod::M1).unwrap().unwrap();
        assert_eq!(m1_quotes.written_at, 111);
        assert_eq!(m1_quotes, aggregate_quote_day(kst_a, ClosedMinutePeriod::M1, &cells_a, 111));

        write_jsonl(
            shared,
            day_minute_first,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [71000.0; 4], (15, 1_065_000), (32401, 32410))],
            None,
        );
        close_day(shared, day_minute_first, 444).unwrap();
        let cells_b = quote_cells(200, 900);
        let outcome_b = publish_quote_day(shared, day_minute_first, &cells_b, &ClosedMinutePeriod::ALL, 555).unwrap();
        assert_eq!(outcome_b, QuotePublishOutcome { date: day_minute_first, stocks: 1, bars_m1: 2, files_written: 7 });

        let kst_b = KstDate::parse_yyyymmdd(&day_minute_first.to_string()).unwrap();
        assert_eq!(minute_closed::read_day(shared, kst_b, ClosedMinutePeriod::M1).unwrap().unwrap().written_at, 444);
        assert_eq!(
            read_closed_quote_day(shared, kst_b, ClosedMinutePeriod::M5).unwrap().unwrap(),
            aggregate_quote_day(kst_b, ClosedMinutePeriod::M5, &cells_b, 555)
        );

        let empty_cells = BTreeMap::new();
        assert_eq!(
            publish_quote_day(shared, day_empty, &empty_cells, &ClosedMinutePeriod::ALL, 600).unwrap(),
            QuotePublishOutcome { date: day_empty, stocks: 0, bars_m1: 0, files_written: 0 }
        );
        assert!(!closed_root(shared).join(day_empty.to_string()).exists());

        assert_eq!(
            publish_quote_day(shared, day_empty, &cells_a, &[], 600).unwrap(),
            QuotePublishOutcome { date: day_empty, stocks: 0, bars_m1: 0, files_written: 0 }
        );
        assert!(!closed_root(shared).join(day_empty.to_string()).exists());
    }

    #[test]
    fn backfill_missing_days_still_closes_minute_bars_when_only_quote_sidecars_exist() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path();
        let day = 20261123u32;
        let today = 20261124u32;
        let cells = quote_cells(150, 600);

        write_jsonl(
            shared,
            day,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0; 4], (10, 700_000), (32401, 32410))],
            None,
        );
        publish_quote_day(shared, day, &cells, &ClosedMinutePeriod::ALL, 100).unwrap();

        let closed = backfill_missing_days(shared, today, 500).unwrap();
        assert_eq!(closed, 1);

        let kst = KstDate::parse_yyyymmdd(&day.to_string()).unwrap();
        assert_eq!(minute_closed::read_day(shared, kst, ClosedMinutePeriod::M1).unwrap().unwrap().stock_bars("005930").count(), 1);
        for period in ClosedMinutePeriod::ALL {
            assert_eq!(
                read_closed_quote_day(shared, kst, period).unwrap().unwrap(),
                aggregate_quote_day(kst, period, &cells, 100)
            );
        }
    }

    #[test]
    fn prune_enforces_quote_sidecar_retention_and_protects_minute_jsonl_without_minute_bins() {
        let tmp = tempfile::tempdir().unwrap();
        let shared = tmp.path();
        let start = KstDate::new(2026, 6, 1).unwrap();
        let total_days = 113i64;
        let today = date_u32(start.add_days(total_days));
        let cells = quote_cells(100, 400);

        for offset in 0..total_days {
            let kst = start.add_days(offset);
            let day = date_u32(kst);
            write_jsonl(
                shared,
                day,
                "k1",
                &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [70000.0; 4], (1, 70_000), (32401, 32402))],
                None,
            );
            if offset == 0 {
                close_day(shared, day, 100).unwrap();
                publish_quote_day(shared, day, &cells, &ClosedMinutePeriod::ALL, 200).unwrap();
            } else {
                seed_closed_minute_day(shared, kst, 100);
                seed_closed_quote_day(shared, kst, &cells, 200);
            }
        }
        write_jsonl(
            shared,
            today,
            "k1",
            &[bar("005930", MinuteInstrument::Stock, Some(MinuteVenue::Krx), 540, [72000.0; 4], (1, 72_000), (32401, 32402))],
            None,
        );

        let quote_only_mid = date_u32(start.add_days(total_days - 10));
        let quote_only_dir = closed_root(shared).join(quote_only_mid.to_string());
        for period in ClosedMinutePeriod::ALL {
            fs::remove_file(quote_only_dir.join(period.file_name())).unwrap();
        }

        let report = prune_archives(shared, today).unwrap();
        assert!(report.removed_period_files > 0);
        assert!(report.removed_quote_files > 0);
        assert_eq!(report.removed_closed_dirs, 1);

        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M1).unwrap().len(), 2);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M3).unwrap().len(), 6);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M5).unwrap().len(), 10);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M10).unwrap().len(), 20);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M15).unwrap().len(), 29);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M30).unwrap().len(), 56);
        assert_eq!(minute_closed::available_days(shared, ClosedMinutePeriod::M60).unwrap().len(), 111);

        assert_eq!(available_closed_quote_days(shared, ClosedMinutePeriod::M1).unwrap().len(), 2);
        assert_eq!(available_closed_quote_days(shared, ClosedMinutePeriod::M3).unwrap().len(), 6);
        assert_eq!(available_closed_quote_days(shared, ClosedMinutePeriod::M5).unwrap().len(), 10);
        assert_eq!(available_closed_quote_days(shared, ClosedMinutePeriod::M10).unwrap().len(), 20);
        assert_eq!(available_closed_quote_days(shared, ClosedMinutePeriod::M15).unwrap().len(), 29);
        assert_eq!(available_closed_quote_days(shared, ClosedMinutePeriod::M30).unwrap().len(), 56);
        assert_eq!(available_closed_quote_days(shared, ClosedMinutePeriod::M60).unwrap().len(), 111);

        assert!(!closed_root(shared).join(date_u32(start).to_string()).exists());
        assert!(closed_root(shared).join(date_u32(start.add_days(1)).to_string()).is_dir());
        assert!(quote_only_dir.is_dir());

        let minute_root = shared.join(DataKind::Minute.folder());
        assert!(minute_root.join(quote_only_mid.to_string()).is_dir());
        assert!(!minute_root.join(date_u32(start.add_days(total_days - 7)).to_string()).exists());
    }
}
