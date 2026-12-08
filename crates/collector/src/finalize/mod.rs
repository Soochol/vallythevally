use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use domain::KstDate;
use server::config::Secret;

use crate::args::{ArgSpec, Arguments};
use crate::calendar::{CachedHolidaysOnly, Calendar, Day};
use crate::raw_read::read_day;

mod check;
mod chunk;
mod complete;
mod coverage;
pub mod daily_micro;
mod manifest;
mod merge;
pub mod micro_minutes;
mod observation;
mod prune;
mod quotes;
mod raw_files;
mod scan;
pub mod schema;

pub(crate) use complete::list_complete_days;
pub use complete::{COMPLETE_FILE_NAME, COMPLETE_FORMAT_VERSION, CompleteFile, REPLACED_SUFFIX, publish_store, recover_all_interrupted_swaps, recover_interrupted_swap};
pub use coverage::{CoverageInput, Gap, Handoff, JournalFact, KeyTimeline, KeyTimelines, StockCoverage, build_coverage};
pub use daily_micro::{DailyMicroReport, DailyMicroRow, write_daily_micro};
pub use manifest::{ManifestOutcome, check_manifest, fill_manifest, require_sealed, write_manifest};
pub use micro_minutes::{
    MicroMinutesBackfillReport, MicroMinutesDayOptions, MicroMinutesDayOutcome, MicroMinutesRangeOptions, MicroMinutesReport,
    backfill_micro_minutes, write_micro_minutes, write_micro_minutes_day,
};
pub use observation::{IndexCheckResult, IndexCheckSummary, JudgedVerdict, JudgmentSummary, MarketOpenSummary, ObservationSummary, TreatedAs};
pub use prune::{
    CompleteState, DayFacts, KeepReason, PRUNE_LOG_NAME, PruneReport, PrunePlan, RetentionSettings, UnfinalizedCount, delete_planned_day, delete_raw_day,
    RawState, first_complete_day, plan_prune, prune_raw, raw_days_without_complete, read_day_facts,
};
pub use quotes::{
    QuoteCellBackfillReport, QuotesReport, backfill_missing_quote_cells, backfill_quote_cells_day, fill_closed_days,
    fill_missing_closed_days, missing_closed_quote_days, recover_all_interrupted_quote_swaps, write_closed_day,
};
pub use raw_files::RawFiles;
pub use check::{Mismatch, StatJson, VERIFY_FILE_NAME, VerifyReport, bucket_count_of, verify_store};
pub use merge::{ROW_GROUP_ROWS, WrittenFile, bucket_file};
pub use scan::{RowStat, Tally, Unfinalized};
pub use schema::{FORMAT_VERSION, bucket_of};

pub const DEFAULT_THREADS: usize = 4;
pub const DEFAULT_BUCKETS: usize = 64;
pub const DEFAULT_SPILL_BUDGET_BYTES: usize = 128 << 20;
const MAX_THREADS: usize = 64;
const MAX_BUCKETS: usize = 999;
const STORE_FOLDER: &str = "store";
const TEMPORARY_SUFFIX: &str = ".tmp";
const SPILL_FOLDER: &str = ".spill";
const QUOTES_EXIT_CODE: u8 = 3;

const SPEC: ArgSpec = ArgSpec {
    value_options: &["date", "from", "to", "threads", "buckets", "keep-early", "keep", "early-period", "shared"],
    flag_options: &["verify-only", "prune", "micro-minutes", "overwrite"],
};

#[derive(Debug, Clone)]
enum FinalizeCommand {
    Day {
        options: Options,
        prune: Option<RetentionSettings>,
        shared_dir: PathBuf,
    },
    MicroMinutesDay(MicroMinutesDayOptions),
    MicroMinutesRange(MicroMinutesRangeOptions),
}

#[derive(Debug, Clone)]
pub struct Options {
    pub data_dir: PathBuf,
    pub date: u32,
    pub threads: usize,
    pub buckets: usize,
    pub verify_only: bool,
    pub spill_budget_bytes: usize,
}

pub struct Written {
    pub store_dir: PathBuf,
    pub tally: Tally,
    pub files: Vec<WrittenFile>,
}

pub fn store_dir(data_dir: &Path, date: u32) -> PathBuf {
    data_dir.join(STORE_FOLDER).join(date.to_string())
}

pub fn temporary_store_dir(data_dir: &Path, date: u32) -> PathBuf {
    data_dir.join(STORE_FOLDER).join(format!("{date}{TEMPORARY_SUFFIX}"))
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    crate::collect::start::init_logging();
    let command = match parse_command(raw_arguments) {
        Ok(parsed) => parsed,
        Err(message) => {
            eprintln!("finalize: {message}");
            return ExitCode::from(2);
        }
    };
    match command {
        FinalizeCommand::MicroMinutesDay(day) => run_micro_minutes_day(&day),
        FinalizeCommand::MicroMinutesRange(range) => run_micro_minutes_range(&range),
        FinalizeCommand::Day { options, prune, shared_dir } => run_finalize_day(&options, prune.as_ref(), &shared_dir),
    }
}

fn run_micro_minutes_day(options: &MicroMinutesDayOptions) -> ExitCode {
    match write_micro_minutes_day(options) {
        Ok(MicroMinutesDayOutcome::Written(report)) => {
            println!("finalize: 분 요약 1일 만듦({}행, {}B), 0일 건너뜀, 0일 실패", report.rows, report.bytes);
            ExitCode::SUCCESS
        }
        Ok(MicroMinutesDayOutcome::Skipped) => {
            println!("finalize: 분 요약 0일 만듦(0행, 0B), 1일 건너뜀, 0일 실패");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("finalize: 분 요약 {} 실패: {error}", options.date);
            ExitCode::FAILURE
        }
    }
}

fn run_micro_minutes_range(options: &MicroMinutesRangeOptions) -> ExitCode {
    match backfill_micro_minutes(options) {
        Ok(report) => {
            let rows: u64 = report.written.iter().map(|day| day.rows).sum();
            let bytes: u64 = report.written.iter().map(|day| day.bytes).sum();
            println!(
                "finalize: 분 요약 {}일 만듦({}행, {}B), {}일 건너뜀, {}일 실패",
                report.written.len(),
                rows,
                bytes,
                report.skipped.len(),
                report.failed.len()
            );
            for (date, detail) in &report.failed {
                eprintln!("finalize: 분 요약 {date} 실패: {detail}");
            }
            if report.failed.is_empty() { ExitCode::SUCCESS } else { ExitCode::FAILURE }
        }
        Err(error) => {
            eprintln!("finalize: 분 요약을 만들 수 없다: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run_finalize_day(options: &Options, prune: Option<&RetentionSettings>, shared_dir: &Path) -> ExitCode {
    match finalize_day_with_shared(options, shared_dir) {
        Ok(report) => {
            println!(
                "finalize: {} 정리 {}줄, 제어 {}줄, 정리 못 함 {}줄, 원문 대조 {}",
                options.date,
                report.lines.finalized,
                report.lines.control,
                report.lines.unfinalized.total,
                if report.passed { "통과" } else { "실패" }
            );
            if !report.passed {
                eprintln!(
                    "finalize: 원문과 Parquet이 {}곳에서 다르다. {}를 본다",
                    report.mismatch_count,
                    temporary_store_dir(&options.data_dir, options.date).join(VERIFY_FILE_NAME).display()
                );
                return ExitCode::FAILURE;
            }
            if options.verify_only {
                return ExitCode::SUCCESS;
            }
            let prune_failed = match prune {
                Some(settings) => !prune_after_finalize(options, settings),
                None => false,
            };
            let quotes_failed = !quotes_after_finalize(options, shared_dir);
            if prune_failed {
                ExitCode::FAILURE
            } else if quotes_failed {
                ExitCode::from(QUOTES_EXIT_CODE)
            } else {
                ExitCode::SUCCESS
            }
        }
        Err(error) => {
            eprintln!("finalize: {}를 정리할 수 없다: {error}", options.date);
            ExitCode::FAILURE
        }
    }
}

pub fn prune_with_cached_calendar(data_dir: &Path, date: u32, settings: &RetentionSettings) -> io::Result<PruneReport> {
    let runtime = tokio::runtime::Builder::new_current_thread().build()?;
    let today = Day::from_yyyymmdd(date).ok_or_else(|| io::Error::other("날짜가 아니다"))?;
    let first_day = first_complete_day(data_dir)?.and_then(Day::from_yyyymmdd).unwrap_or(today);
    let calendar = runtime.block_on(Calendar::load_from_year(
        data_dir,
        &CachedHolidaysOnly,
        &Secret::new(String::new()),
        today.unix_ms_at_kst(20, 0),
        first_day.year(),
    ));
    prune_raw(data_dir, date, &calendar, settings)
}

fn prune_after_finalize(options: &Options, settings: &RetentionSettings) -> bool {
    match prune_with_cached_calendar(&options.data_dir, options.date, settings) {
        Ok(report) => {
            println!("finalize: 원문 지우기 {}일 지움, {}일 남김, {}일 실패", report.deleted.len(), report.kept.len(), report.failed.len());
            report.failed.is_empty()
        }
        Err(error) => {
            eprintln!("finalize: 원문을 지울 수 없다: {error}");
            false
        }
    }
}

fn quotes_after_finalize(options: &Options, shared_dir: &Path) -> bool {
    match fill_closed_days(&options.data_dir, shared_dir, options.date, options.threads) {
        Ok(reports) => {
            let stocks: usize = reports.iter().map(|report| report.stocks).sum();
            let minutes: usize = reports.iter().map(|report| report.minutes).sum();
            println!("finalize: 분 호가 {}일, {}종목, {}분 만듦", reports.len(), stocks, minutes);
            true
        }
        Err(error) => {
            eprintln!("finalize: 분 호가를 만들지 못했다: {error}");
            false
        }
    }
}

fn parse_command(raw_arguments: &[String]) -> Result<FinalizeCommand, String> {
    let arguments = Arguments::parse(raw_arguments, &SPEC).map_err(|error| error.to_string())?;
    let data_dir = arguments.data_dir();
    let shared_dir = arguments.value("shared").map_or_else(|| data_dir.join("shared"), PathBuf::from);
    let threads = bounded(&arguments, "threads", DEFAULT_THREADS, MAX_THREADS)?;
    let buckets = bounded(&arguments, "buckets", DEFAULT_BUCKETS, MAX_BUCKETS)?;

    if arguments.flag("micro-minutes") {
        let retention_given = ["keep-early", "keep", "early-period"].iter().any(|name| arguments.value(name).is_some());
        if arguments.flag("verify-only") || arguments.flag("prune") || retention_given {
            return Err("--micro-minutes는 --verify-only, --prune 옵션과 함께 쓸 수 없습니다".to_owned());
        }
        let overwrite = arguments.flag("overwrite");
        match (arguments.value("from"), arguments.value("to"), arguments.value("date")) {
            (Some(from_raw), Some(to_raw), None) => {
                let from = parse_calendar_date(from_raw)?;
                let to = parse_calendar_date(to_raw)?;
                if from > to {
                    return Err("--from은 --to보다 늦을 수 없습니다".to_owned());
                }
                return Ok(FinalizeCommand::MicroMinutesRange(MicroMinutesRangeOptions {
                    data_dir,
                    shared_dir,
                    from,
                    to,
                    threads,
                    buckets,
                    overwrite,
                }));
            }
            (None, None, Some(date_raw)) => {
                let date = parse_calendar_date(date_raw)?;
                return Ok(FinalizeCommand::MicroMinutesDay(MicroMinutesDayOptions {
                    data_dir,
                    shared_dir,
                    date,
                    threads,
                    buckets,
                    overwrite,
                }));
            }
            (Some(_), None, _) | (None, Some(_), _) => {
                return Err("--from과 --to는 함께 적어야 합니다".to_owned());
            }
            (Some(_), Some(_), Some(_)) => {
                return Err("--date와 --from/--to는 함께 쓸 수 없습니다".to_owned());
            }
            (None, None, None) => {
                return Err("--micro-minutes는 --from YYYYMMDD --to YYYYMMDD 또는 --date YYYYMMDD가 필요합니다".to_owned());
            }
        }
    }

    if arguments.value("from").is_some() || arguments.value("to").is_some() || arguments.flag("overwrite") {
        return Err("--from, --to, --overwrite는 --micro-minutes와 함께 씁니다".to_owned());
    }

    let date = arguments.value("date").ok_or("--date YYYYMMDD가 필요합니다")?;
    let options = Options {
        data_dir,
        date: parse_calendar_date(date)?,
        threads,
        buckets,
        verify_only: arguments.flag("verify-only"),
        spill_budget_bytes: DEFAULT_SPILL_BUDGET_BYTES,
    };
    Ok(FinalizeCommand::Day { options, prune: parse_retention(&arguments)?, shared_dir })
}

fn parse_calendar_date(raw: &str) -> Result<u32, String> {
    if raw.starts_with('0') {
        return Err(format!("날짜는 유효한 YYYYMMDD여야 합니다: {raw:?}"));
    }
    KstDate::parse_yyyymmdd(raw)
        .and_then(|_| raw.parse::<u32>().ok())
        .ok_or_else(|| format!("날짜는 유효한 YYYYMMDD여야 합니다: {raw:?}"))
}

fn parse_retention(arguments: &Arguments) -> Result<Option<RetentionSettings>, String> {
    let given = ["keep-early", "keep", "early-period"].iter().any(|name| arguments.value(name).is_some());
    if !arguments.flag("prune") {
        return if given { Err("--keep-early, --keep, --early-period는 --prune과 함께 쓴다".to_owned()) } else { Ok(None) };
    }
    RetentionSettings::from_arguments(arguments).map(Some)
}

fn bounded(arguments: &Arguments, name: &str, default: usize, max: usize) -> Result<usize, String> {
    let Some(text) = arguments.value(name) else { return Ok(default) };
    text.parse::<usize>()
        .ok()
        .filter(|value| (1..=max).contains(value))
        .ok_or_else(|| format!("--{name}은 1 이상 {max} 이하의 정수여야 합니다: {text:?}"))
}

pub fn finalize_day(options: &Options) -> io::Result<VerifyReport> {
    finalize_day_with_shared(options, &options.data_dir.join("shared"))
}

pub fn finalize_day_with_shared(options: &Options, shared_dir: &Path) -> io::Result<VerifyReport> {
    if options.verify_only {
        let tally = tally_day(options)?;
        let temporary = temporary_store_dir(&options.data_dir, options.date);
        let store_dir = if temporary.is_dir() { temporary } else { self::store_dir(&options.data_dir, options.date) };
        if !store_dir.is_dir() {
            return Err(io::Error::new(io::ErrorKind::NotFound, format!("{}가 없다", store_dir.display())));
        }
        let buckets = bucket_count_of(&store_dir)?.unwrap_or(options.buckets);
        return verify_store(&store_dir, options.date, buckets, options.threads, &tally);
    }
    recover_interrupted_swap(&options.data_dir, options.date)?;
    let raw_files = RawFiles::of_day(&options.data_dir, options.date)?;
    let written = write_store(options)?;
    let report = verify_store(&written.store_dir, options.date, options.buckets, options.threads, &written.tally)?;
    if seal_day(options, &report, raw_files)? {
        if let Err(error) = crate::shared::flow::remove_finished_days(shared_dir, &options.data_dir) {
            tracing::warn!(%error, shared_dir = %shared_dir.display(), "지난 종목 흐름 폴더를 지우지 못했습니다");
        }
        if let Err(error) = daily_micro::write_daily_micro(&options.data_dir, shared_dir, options.date, options.threads) {
            tracing::warn!(%error, shared_dir = %shared_dir.display(), date = options.date, "일별 미시구조 요약 파일을 쓰지 못했습니다");
        }
        if let Err(error) = micro_minutes::write_micro_minutes(&options.data_dir, shared_dir, options.date, options.threads, options.buckets) {
            tracing::warn!(%error, shared_dir = %shared_dir.display(), date = options.date, "분 요약 파일을 쓰지 못했습니다");
        }
    }
    Ok(report)
}

pub fn seal_day(options: &Options, report: &VerifyReport, raw_files: RawFiles) -> io::Result<bool> {
    if !report.passed {
        return Ok(false);
    }
    let temporary = temporary_store_dir(&options.data_dir, options.date);
    complete::write_complete(&temporary, &complete::build_complete(&options.data_dir, options.date, report, raw_files)?)?;
    write_manifest(&temporary, options.date)?;
    publish_store(&options.data_dir, options.date)?;
    Ok(true)
}

pub fn tally_day(options: &Options) -> io::Result<Tally> {
    let reader = read_day(&options.data_dir, options.date)?;
    Ok(scan::scan(reader, None, options.threads, options.buckets, options.spill_budget_bytes)?.tally)
}

pub fn write_store(options: &Options) -> io::Result<Written> {
    let reader = read_day(&options.data_dir, options.date)?;
    let store_dir = temporary_store_dir(&options.data_dir, options.date);
    let removed = if store_dir.is_dir() { fs::remove_dir_all(&store_dir) } else { fs::remove_file(&store_dir) };
    match removed {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let spill_root = store_dir.join(SPILL_FOLDER);
    fs::create_dir_all(&spill_root)?;
    let result = write_buckets(options, reader, &store_dir, &spill_root);
    let _ = fs::remove_dir_all(&spill_root);
    let (tally, files) = result?;
    Ok(Written { store_dir, tally, files })
}

fn write_buckets(
    options: &Options,
    reader: crate::raw_read::RawDayReader,
    store_dir: &Path,
    spill_root: &Path,
) -> io::Result<(Tally, Vec<WrittenFile>)> {
    let spill = scan::SpillLayout::new(spill_root.to_path_buf());
    let scanned = scan::scan(reader, Some(&spill), options.threads, options.buckets, options.spill_budget_bytes)?;
    let tasks: Vec<(usize, usize)> = scanned.spilled.iter().copied().collect();
    let files = merge::merge(store_dir, &spill, options.threads, &tasks, options.buckets, options.threads)?;
    Ok((scanned.tally, files))
}

#[cfg(test)]
mod command_tests {
    use super::*;

    fn args(tokens: &[&str]) -> Vec<String> {
        tokens.iter().map(|token| (*token).to_owned()).collect()
    }

    #[test]
    fn parses_micro_minutes_range_and_overwrite() {
        let parsed = parse_command(&args(&[
            "--micro-minutes",
            "--from",
            "20261101",
            "--to",
            "20261130",
            "--overwrite",
            "--threads",
            "2",
            "--buckets",
            "16",
            "--data",
            "/tmp/data",
            "--shared",
            "/tmp/shared",
        ]))
        .unwrap();
        let FinalizeCommand::MicroMinutesRange(opts) = parsed else {
            panic!("expected MicroMinutesRange");
        };
        assert_eq!(opts.from, 20_261_101);
        assert_eq!(opts.to, 20_261_130);
        assert!(opts.overwrite);
        assert_eq!(opts.threads, 2);
        assert_eq!(opts.buckets, 16);
        assert_eq!(opts.data_dir, PathBuf::from("/tmp/data"));
        assert_eq!(opts.shared_dir, PathBuf::from("/tmp/shared"));
    }

    #[test]
    fn parses_micro_minutes_single_date() {
        let parsed = parse_command(&args(&["--micro-minutes", "--date", "20261124"])).unwrap();
        let FinalizeCommand::MicroMinutesDay(opts) = parsed else {
            panic!("expected MicroMinutesDay");
        };
        assert_eq!(opts.date, 20_261_124);
        assert!(!opts.overwrite);
    }

    #[test]
    fn rejects_invalid_micro_minutes_option_combinations() {
        assert!(parse_command(&args(&["--micro-minutes"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--from", "20261124"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--from", "20261125", "--to", "20261124"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--date", "20261124", "--from", "20261124", "--to", "20261125"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--date", "20261124", "--prune"])).is_err());
        assert!(parse_command(&args(&["--date", "20261124", "--overwrite"])).is_err());
        assert!(parse_command(&args(&["--date", "20261124", "--from", "20261101", "--to", "20261124"])).is_err());
    }

    #[test]
    fn rejects_impossible_calendar_dates_with_exit_code_2_and_inits_tracing() {
        assert!(parse_command(&args(&["--micro-minutes", "--date", "20260230"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--date", "20260229"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--from", "20260430", "--to", "20260431"])).is_err());
        assert!(parse_command(&args(&["--date", "20260230"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--date", "20240229"])).is_ok());

        assert_eq!(run(&args(&["--micro-minutes", "--date", "20260230"])), ExitCode::from(2));
        assert!(tracing::dispatcher::has_been_set());
    }

    #[test]
    fn rejects_leading_zero_eight_digit_dates_with_exit_code_2() {
        assert!(parse_command(&args(&["--micro-minutes", "--date", "00261124"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--from", "00261124", "--to", "20261124"])).is_err());
        assert!(parse_command(&args(&["--micro-minutes", "--from", "20261124", "--to", "09991231"])).is_err());
        assert!(parse_command(&args(&["--date", "00261124"])).is_err());
        assert_eq!(run(&args(&["--micro-minutes", "--date", "00261124"])), ExitCode::from(2));
    }
}
