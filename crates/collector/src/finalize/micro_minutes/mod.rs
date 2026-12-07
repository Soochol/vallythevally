mod scan;
mod storage;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::thread;

use domain::StockCode;
use serde::Deserialize;
use server::shared_data::micro_minutes::{self, DayBounds, MicroMinuteRow, StockMinuteFolder};

use super::complete::{REPLACED_SUFFIX, list_complete_days, read_verified_complete_json};
use super::store_dir;
use crate::fs_util::{ArchiveLock, recover_interrupted_dir_swaps, remove_entries_with_prefix, remove_path_if_exists, swap_directory};

const SPILL_FOLDER: &str = ".spill";
const DATE_FOLDER_LEN: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicroMinutesReport {
    pub date: u32,
    pub stocks: usize,
    pub rows: u64,
    pub files: usize,
    pub bytes: u64,
    pub dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicroMinutesDayOptions {
    pub data_dir: PathBuf,
    pub shared_dir: PathBuf,
    pub date: u32,
    pub threads: usize,
    pub buckets: usize,
    pub overwrite: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MicroMinutesDayOutcome {
    Written(MicroMinutesReport),
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicroMinutesRangeOptions {
    pub data_dir: PathBuf,
    pub shared_dir: PathBuf,
    pub from: u32,
    pub to: u32,
    pub threads: usize,
    pub buckets: usize,
    pub overwrite: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MicroMinutesBackfillReport {
    pub written: Vec<MicroMinutesReport>,
    pub skipped: Vec<u32>,
    pub failed: Vec<(u32, String)>,
}

struct BuildStats {
    stocks: usize,
    rows: u64,
    files: usize,
    bytes: u64,
}

struct WriteJob<'a> {
    day_store: &'a Path,
    shared_dir: &'a Path,
    date: u32,
    bounds: DayBounds,
    raw_buckets: usize,
    threads: usize,
    buckets: usize,
}

#[derive(Deserialize)]
struct MicroMinutesComplete {
    verify: MicroMinutesVerify,
    #[serde(default)]
    stocks: Option<Vec<MicroMinutesStock>>,
}

#[derive(Deserialize)]
struct MicroMinutesVerify {
    #[serde(default)]
    buckets: Option<usize>,
}

#[derive(Deserialize)]
struct MicroMinutesStock {
    code: String,
    #[serde(default)]
    registered: bool,
    #[serde(default)]
    received: bool,
}

pub fn write_micro_minutes(data_dir: &Path, shared_dir: &Path, date: u32, threads: usize, buckets: usize) -> io::Result<MicroMinutesReport> {
    write_micro_minutes_with_hook(data_dir, shared_dir, date, threads, buckets, |_| Ok(()))
}

pub fn write_micro_minutes_day(options: &MicroMinutesDayOptions) -> io::Result<MicroMinutesDayOutcome> {
    write_micro_minutes_day_with_hooks(options, |_| Ok(()), swap_directory)
}

fn write_micro_minutes_with_hook(
    data_dir: &Path,
    shared_dir: &Path,
    date: u32,
    threads: usize,
    buckets: usize,
    on_bucket_written: impl Fn(usize) -> io::Result<()> + Sync,
) -> io::Result<MicroMinutesReport> {
    write_micro_minutes_with_hooks(data_dir, shared_dir, date, threads, buckets, on_bucket_written, swap_directory)
}

#[cfg(test)]
fn write_micro_minutes_with_swap_hook(
    data_dir: &Path,
    shared_dir: &Path,
    date: u32,
    threads: usize,
    buckets: usize,
    swap_dir: impl FnOnce(&Path, &Path, &str) -> io::Result<()>,
) -> io::Result<MicroMinutesReport> {
    write_micro_minutes_with_hooks(data_dir, shared_dir, date, threads, buckets, |_| Ok(()), swap_dir)
}

fn write_micro_minutes_with_hooks(
    data_dir: &Path,
    shared_dir: &Path,
    date: u32,
    threads: usize,
    buckets: usize,
    on_bucket_written: impl Fn(usize) -> io::Result<()> + Sync,
    swap_dir: impl FnOnce(&Path, &Path, &str) -> io::Result<()>,
) -> io::Result<MicroMinutesReport> {
    let options = MicroMinutesDayOptions {
        data_dir: data_dir.to_path_buf(),
        shared_dir: shared_dir.to_path_buf(),
        date,
        threads,
        buckets,
        overwrite: true,
    };
    match write_micro_minutes_day_with_hooks(&options, on_bucket_written, swap_dir)? {
        MicroMinutesDayOutcome::Written(report) => Ok(report),
        MicroMinutesDayOutcome::Skipped => unreachable!("overwrite=true는 건너뛰지 않는다"),
    }
}

fn write_micro_minutes_day_with_hooks(
    options: &MicroMinutesDayOptions,
    on_bucket_written: impl Fn(usize) -> io::Result<()> + Sync,
    swap_dir: impl FnOnce(&Path, &Path, &str) -> io::Result<()>,
) -> io::Result<MicroMinutesDayOutcome> {
    if options.buckets == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "버킷 수는 1 이상이어야 합니다"));
    }
    let bounds = DayBounds::parse(options.date)?;
    let day_store = store_dir(&options.data_dir, options.date);
    if !day_store.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, format!("{}가 없다", day_store.display())));
    }
    let (stocks, raw_buckets) = read_micro_minutes_complete(&options.data_dir, options.date)?;

    let root = micro_minutes::root_dir(&options.shared_dir);
    let _lock = acquire_and_clean_root(&root)?;

    let day_dir = micro_minutes::day_dir(&options.shared_dir, &options.date.to_string());
    if should_skip_existing_day(&day_dir, options.overwrite)? {
        return Ok(MicroMinutesDayOutcome::Skipped);
    }

    let job = WriteJob {
        day_store: &day_store,
        shared_dir: &options.shared_dir,
        date: options.date,
        bounds,
        raw_buckets,
        threads: options.threads,
        buckets: options.buckets,
    };
    write_micro_minutes_locked(&job, stocks, &on_bucket_written, swap_dir).map(MicroMinutesDayOutcome::Written)
}

pub fn backfill_micro_minutes(options: &MicroMinutesRangeOptions) -> io::Result<MicroMinutesBackfillReport> {
    if options.from > options.to {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "--from은 --to보다 늦을 수 없습니다"));
    }
    if options.buckets == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "버킷 수는 1 이상이어야 합니다"));
    }
    let candidates: Vec<u32> = list_complete_days(&options.data_dir)?
        .into_iter()
        .filter(|&date| date >= options.from && date <= options.to)
        .collect();
    let root = micro_minutes::root_dir(&options.shared_dir);
    if candidates.is_empty() && !root.is_dir() {
        return Ok(MicroMinutesBackfillReport::default());
    }

    let _lock = acquire_and_clean_root(&root)?;
    if candidates.is_empty() {
        return Ok(MicroMinutesBackfillReport::default());
    }

    let mut report = MicroMinutesBackfillReport::default();
    for date in candidates {
        let (stocks, raw_buckets) = match read_micro_minutes_complete(&options.data_dir, date) {
            Ok(parsed) => parsed,
            Err(error) => {
                tracing::warn!(date, %error, "검증 통과한 complete.json이 아니어서 분 요약 백필에서 건너뜁니다");
                continue;
            }
        };
        let day_dir = micro_minutes::day_dir(&options.shared_dir, &date.to_string());
        match should_skip_existing_day(&day_dir, options.overwrite) {
            Ok(true) => {
                report.skipped.push(date);
                continue;
            }
            Ok(false) => {}
            Err(error) => {
                report.failed.push((date, error.to_string()));
                continue;
            }
        }
        let bounds = match DayBounds::parse(date) {
            Ok(bounds) => bounds,
            Err(error) => {
                report.failed.push((date, error.to_string()));
                continue;
            }
        };
        let day_store = store_dir(&options.data_dir, date);
        let job = WriteJob {
            day_store: &day_store,
            shared_dir: &options.shared_dir,
            date,
            bounds,
            raw_buckets,
            threads: options.threads,
            buckets: options.buckets,
        };
        match write_micro_minutes_locked(&job, stocks, &|_| Ok(()), swap_directory) {
            Ok(written) => report.written.push(written),
            Err(error) => report.failed.push((date, error.to_string())),
        }
    }
    Ok(report)
}

fn acquire_and_clean_root(root: &Path) -> io::Result<ArchiveLock> {
    let lock = ArchiveLock::acquire(root)?;
    recover_interrupted_dir_swaps(root, REPLACED_SUFFIX, None)?;
    remove_stale_tmp_dirs(root);
    Ok(lock)
}

fn read_micro_minutes_complete(data_dir: &Path, date: u32) -> io::Result<(Vec<MicroMinutesStock>, usize)> {
    let verified: MicroMinutesComplete = read_verified_complete_json(data_dir, date)?;
    let raw_buckets = verified
        .verify
        .buckets
        .filter(|&count| count > 0)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "complete.json에 유효한 verify.buckets가 없다"))?;
    let Some(stocks) = verified.stocks else {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "complete.json에 stocks가 없다"));
    };
    Ok((stocks, raw_buckets))
}

fn should_skip_existing_day(day_dir: &Path, overwrite: bool) -> io::Result<bool> {
    if overwrite {
        return Ok(false);
    }
    match fs::symlink_metadata(day_dir) {
        Ok(metadata) if metadata.file_type().is_dir() => Ok(true),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("{} 경로가 폴더가 아니어서 overwrite=false로 덮어쓸 수 없다", day_dir.display()),
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn write_micro_minutes_locked(
    job: &WriteJob<'_>,
    stocks: Vec<MicroMinutesStock>,
    on_bucket_written: &(impl Fn(usize) -> io::Result<()> + Sync),
    swap_dir: impl FnOnce(&Path, &Path, &str) -> io::Result<()>,
) -> io::Result<MicroMinutesReport> {
    let allowed_stocks = collect_allowed_stocks(stocks);
    let root = micro_minutes::root_dir(job.shared_dir);
    let date_text = job.date.to_string();
    let tmp_dir = micro_minutes::day_dir(job.shared_dir, &format!(".{date_text}.tmp-{}", std::process::id()));
    remove_path_if_exists(&tmp_dir)?;
    fs::create_dir_all(&tmp_dir)?;

    let final_dir = micro_minutes::day_dir(job.shared_dir, &date_text);
    let replaced_prefix = format!("{date_text}{REPLACED_SUFFIX}");
    let stats = match (|| -> io::Result<BuildStats> {
        let stats = build_day_in_tmp(job, &tmp_dir, &allowed_stocks, on_bucket_written)?;
        swap_dir(&tmp_dir, &final_dir, &replaced_prefix)?;
        Ok(stats)
    })() {
        Ok(stats) => stats,
        Err(error) => {
            let _ = remove_path_if_exists(&tmp_dir);
            return Err(error);
        }
    };
    remove_entries_with_prefix(&root, &replaced_prefix);

    Ok(MicroMinutesReport {
        date: job.date,
        stocks: stats.stocks,
        rows: stats.rows,
        files: stats.files,
        bytes: stats.bytes,
        dir: final_dir,
    })
}

fn collect_allowed_stocks(stocks: Vec<MicroMinutesStock>) -> BTreeSet<String> {
    stocks
        .into_iter()
        .filter(|stock| stock.registered && stock.received && StockCode::parse(&stock.code).is_ok())
        .map(|stock| stock.code)
        .collect()
}

fn build_day_in_tmp(
    job: &WriteJob<'_>,
    tmp_dir: &Path,
    allowed_stocks: &BTreeSet<String>,
    on_bucket_written: &(impl Fn(usize) -> io::Result<()> + Sync),
) -> io::Result<BuildStats> {
    if allowed_stocks.is_empty() {
        return Ok(BuildStats { stocks: 0, rows: 0, files: 0, bytes: 0 });
    }
    let raw_buckets = scan::collect_raw_buckets(job.day_store, job.raw_buckets)?;
    if raw_buckets.is_empty() {
        return Ok(BuildStats { stocks: 0, rows: 0, files: 0, bytes: 0 });
    }

    let spill_dir = tmp_dir.join(SPILL_FOLDER);
    fs::create_dir_all(&spill_dir)?;

    let scan_workers = job.threads.max(1).min(raw_buckets.len());
    let next_raw = AtomicUsize::new(0);
    let scan_failure: Mutex<Option<io::Error>> = Mutex::new(None);
    let touched_buckets: Mutex<BTreeSet<usize>> = Mutex::new(BTreeSet::new());

    thread::scope(|scope| {
        let raw_buckets_ref = &raw_buckets;
        let spill_dir_ref = &spill_dir;
        let next_raw_ref = &next_raw;
        let scan_failure_ref = &scan_failure;
        let touched_buckets_ref = &touched_buckets;
        for worker_id in 0..scan_workers {
            scope.spawn(move || {
                let mut local_touched = BTreeSet::new();
                loop {
                    if scan_failure_ref.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some() {
                        return;
                    }
                    let index = next_raw_ref.fetch_add(1, Ordering::Relaxed);
                    let Some(&raw_bucket) = raw_buckets_ref.get(index) else { break };
                    match process_raw_bucket(job, raw_bucket, allowed_stocks, spill_dir_ref, worker_id) {
                        Ok(buckets) => local_touched.extend(buckets),
                        Err(error) => {
                            scan_failure_ref.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert(error);
                            return;
                        }
                    }
                }
                touched_buckets_ref.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).extend(local_touched);
            });
        }
    });

    if let Some(error) = scan_failure.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()) {
        return Err(error);
    }

    let buckets_to_write: Vec<usize> = touched_buckets.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()).into_iter().collect();
    if buckets_to_write.is_empty() {
        fs::remove_dir_all(&spill_dir)?;
        return Ok(BuildStats { stocks: 0, rows: 0, files: 0, bytes: 0 });
    }

    let write_workers = job.threads.max(1).min(buckets_to_write.len());
    let next_out = AtomicUsize::new(0);
    let write_failure: Mutex<Option<io::Error>> = Mutex::new(None);
    let total_stocks = AtomicUsize::new(0);
    let total_rows = AtomicU64::new(0);
    let total_files = AtomicUsize::new(0);
    let total_bytes = AtomicU64::new(0);

    thread::scope(|scope| {
        for _ in 0..write_workers {
            scope.spawn(|| {
                loop {
                    if write_failure.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some() {
                        return;
                    }
                    let index = next_out.fetch_add(1, Ordering::Relaxed);
                    let Some(&out_bucket) = buckets_to_write.get(index) else { return };
                    match storage::finalize_output_bucket(&spill_dir, scan_workers, tmp_dir, out_bucket, job.buckets, on_bucket_written) {
                        Ok(Some(result)) => {
                            total_stocks.fetch_add(result.stocks, Ordering::Relaxed);
                            total_rows.fetch_add(result.rows, Ordering::Relaxed);
                            total_files.fetch_add(1, Ordering::Relaxed);
                            total_bytes.fetch_add(result.bytes, Ordering::Relaxed);
                        }
                        Ok(None) => {}
                        Err(error) => {
                            write_failure.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert(error);
                            return;
                        }
                    }
                }
            });
        }
    });

    if let Some(error) = write_failure.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()) {
        return Err(error);
    }

    fs::remove_dir_all(&spill_dir)?;
    Ok(BuildStats {
        stocks: total_stocks.load(Ordering::Relaxed),
        rows: total_rows.load(Ordering::Relaxed),
        files: total_files.load(Ordering::Relaxed),
        bytes: total_bytes.load(Ordering::Relaxed),
    })
}

fn process_raw_bucket(
    job: &WriteJob<'_>,
    raw_bucket: usize,
    allowed_stocks: &BTreeSet<String>,
    spill_dir: &Path,
    worker_id: usize,
) -> io::Result<BTreeSet<usize>> {
    let mut stocks: BTreeMap<String, StockMinuteFolder> = BTreeMap::new();
    let scope = scan::RawBucketScope { bucket: raw_bucket, total: job.raw_buckets };
    scan::scan_bucket_types(job.day_store, scope, &job.bounds, allowed_stocks, &mut stocks)?;

    let mut by_output_bucket: BTreeMap<usize, Vec<MicroMinuteRow>> = BTreeMap::new();
    for (symbol, folder) in stocks {
        let out_bucket = micro_minutes::bucket_of(&symbol, job.buckets);
        let rows = folder.into_rows(&symbol);
        if !rows.is_empty() {
            by_output_bucket.entry(out_bucket).or_default().extend(rows);
        }
    }

    let mut touched = BTreeSet::new();
    for (out_bucket, rows) in by_output_bucket {
        let path = storage::spill_file_path(spill_dir, worker_id, out_bucket);
        storage::append_spill_rows(&path, &rows)?;
        touched.insert(out_bucket);
    }
    Ok(touched)
}

fn remove_stale_tmp_dirs(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        if entry.file_name().to_str().is_some_and(is_stale_tmp_dir_name) {
            let _ = remove_path_if_exists(&entry.path());
        }
    }
}

fn is_stale_tmp_dir_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix('.') else { return false };
    let Some((date_part, suffix)) = rest.split_once(".tmp-") else { return false };
    date_part.len() == DATE_FOLDER_LEN && date_part.bytes().all(|byte| byte.is_ascii_digit()) && !suffix.is_empty()
}
