use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use server::collected_store::remote::is_cache_root;
use server::collected_store::warm::{WARM_ROOT_MARK_FILE_NAME, days_in, warm_root};

use crate::args::{ArgSpec, Arguments};
use crate::finalize::{ManifestOutcome, check_manifest, fill_manifest, list_complete_days, require_sealed, store_dir};
use crate::fs_util::ArchiveLock;

mod alerts;
mod cache;
mod mover;
mod upload;
mod window;

pub use alerts::{FailureKey, FailureKind};
pub use cache::{CacheReport, DEFAULT_CAPACITY_GB, sync_cache};
pub use mover::{DEFAULT_KEEP_DAYS, MoveReport, move_sealed_days};
pub use server::collected_store::r2::{ObjectDigest, R2Bucket, R2Error};
pub use upload::{DayFailure, UploadReport, upload_sealed_days};
pub use window::{WindowReport, trim_local_days};

pub const WARM_DIR_VARIABLE: &str = "VALLY_WARM_DIR";
pub const R2_CONFIG_VARIABLE: &str = "VALLY_WARM_R2_CONFIG";
pub const ALERT_COMMAND_VARIABLE: &str = "VALLY_WARM_ALERT_COMMAND";
pub const CACHE_DIR_VARIABLE: &str = "VALLY_WARM_CACHE_DIR";
pub const CACHE_CAPACITY_VARIABLE: &str = "VALLY_WARM_CACHE_GB";
pub const LOCAL_KEEP_DAYS_VARIABLE: &str = "VALLY_WARM_LOCAL_KEEP_DAYS";
const BYTES_PER_GB: u64 = 1_000_000_000;
const PLACEMENT_LOCK_FOLDER: &str = "placement";

const USAGE: &str = "사용법: collector warm <manifest|verify> [--data <폴더>] [--date YYYYMMDD]\n       collector warm move [--data <폴더>] [--warm <보관 뿌리>] [--keep-days N]\n       collector warm upload [--data <폴더>] [--config <R2 설정 파일>] [--date YYYYMMDD]\n       collector warm cache [--data <폴더>] [--cache <캐시 뿌리>] [--config <R2 설정 파일>] [--capacity-gb N] [--keep-days N]";

const SPEC: ArgSpec = ArgSpec { value_options: &["date"], flag_options: &[] };
const MOVE_SPEC: ArgSpec = ArgSpec { value_options: &["warm", "keep-days"], flag_options: &[] };
const UPLOAD_SPEC: ArgSpec = ArgSpec { value_options: &["config", "date"], flag_options: &[] };
const CACHE_SPEC: ArgSpec = ArgSpec { value_options: &["cache", "config", "capacity-gb", "keep-days"], flag_options: &[] };

#[derive(Debug, Clone, Copy)]
enum Action {
    Manifest,
    Verify,
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    crate::collect::start::init_logging();
    let Some((action, rest)) = raw_arguments.split_first() else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    let action = match action.as_str() {
        "move" => return run_move(rest),
        "upload" => return run_upload(rest),
        "cache" => return run_cache(rest),
        "manifest" => Action::Manifest,
        "verify" => Action::Verify,
        unknown => {
            eprintln!("warm: 알 수 없는 동작입니다: {unknown}\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    let arguments = match Arguments::parse(rest, &SPEC) {
        Ok(arguments) => arguments,
        Err(error) => {
            eprintln!("warm: {error}");
            return ExitCode::from(2);
        }
    };
    let data_dir = arguments.data_dir();
    let dates = match arguments.value("date") {
        Some(text) => match parse_date(text) {
            Some(date) => vec![date],
            None => {
                eprintln!("warm: 날짜는 유효한 YYYYMMDD여야 합니다: {text:?}");
                return ExitCode::from(2);
            }
        },
        None => match listed_days(&data_dir, action) {
            Ok(dates) => dates,
            Err(error) => {
                eprintln!("warm: 봉인일을 셀 수 없습니다: {error}");
                return ExitCode::FAILURE;
            }
        },
    };
    match action {
        Action::Manifest => fill_manifests(&data_dir, &dates),
        Action::Verify => verify_days(&data_dir, &dates),
    }
}

fn run_move(raw_arguments: &[String]) -> ExitCode {
    let arguments = match Arguments::parse(raw_arguments, &MOVE_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => {
            eprintln!("warm: {error}");
            return ExitCode::from(2);
        }
    };
    let keep_days = match arguments.value("keep-days").map(str::parse::<usize>) {
        None => DEFAULT_KEEP_DAYS,
        Some(Ok(days)) if days > 0 => days,
        Some(_) => {
            eprintln!("warm: --keep-days는 1 이상의 정수여야 합니다");
            return ExitCode::from(2);
        }
    };
    let configured = arguments.value("warm").map(PathBuf::from).or_else(|| std::env::var_os(WARM_DIR_VARIABLE).map(PathBuf::from));
    let Some(warm) = configured.filter(|path| !path.as_os_str().is_empty()) else {
        println!("warm: 보관 뿌리({WARM_DIR_VARIABLE})가 비어 있어 아무것도 옮기지 않습니다");
        return ExitCode::SUCCESS;
    };
    match move_sealed_days(&arguments.data_dir(), &warm, keep_days) {
        Ok(report) => {
            for (date, detail) in &report.failed {
                eprintln!("warm: {date} 옮기지 못했습니다: {detail}");
            }
            println!("warm: {}일 옮김, {}일 남은 삭제 마저 함, {}일 실패", report.moved.len(), report.cleaned.len(), report.failed.len());
            exit_of(report.failed.len())
        }
        Err(error) => {
            eprintln!("warm: 옮길 수 없습니다: {error}");
            ExitCode::FAILURE
        }
    }
}

pub(crate) fn hold_day_placement(data_dir: &Path) -> std::io::Result<ArchiveLock> {
    ArchiveLock::acquire(&data_dir.join("store").join(PLACEMENT_LOCK_FOLDER))
}

fn run_upload(raw_arguments: &[String]) -> ExitCode {
    let arguments = match Arguments::parse(raw_arguments, &UPLOAD_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => {
            eprintln!("warm: {error}");
            return ExitCode::from(2);
        }
    };
    let only = match arguments.value("date").map(|text| parse_date(text).ok_or(text)) {
        None => None,
        Some(Ok(date)) => Some(date),
        Some(Err(text)) => {
            eprintln!("warm: 날짜는 유효한 YYYYMMDD여야 합니다: {text:?}");
            return ExitCode::from(2);
        }
    };
    let configured = arguments.value("config").map(PathBuf::from).or_else(|| std::env::var_os(R2_CONFIG_VARIABLE).map(PathBuf::from));
    let bucket = match configured.filter(|path| !path.as_os_str().is_empty()).map(|path| R2Bucket::load(&path)).transpose() {
        Ok(bucket) => bucket.flatten(),
        Err(error) => {
            eprintln!("warm: R2 설정을 읽을 수 없습니다: {error}");
            return setup_failed(&arguments.data_dir());
        }
    };
    let Some(bucket) = bucket else {
        println!("warm: R2 설정({R2_CONFIG_VARIABLE})이 없어 아무것도 올리지 않습니다");
        let data_dir = arguments.data_dir();
        if upload::receipt_folder(&data_dir).is_dir() {
            notify(&data_dir, &BTreeSet::new(), |_| false);
        }
        return ExitCode::SUCCESS;
    };
    let outcome = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .and_then(|runtime| runtime.block_on(upload_sealed_days(&arguments.data_dir(), &bucket, only)));
    match outcome {
        Ok(report) => {
            for failure in &report.failed {
                eprintln!("warm: {} 올리지 못했습니다: {}", failure.date, failure.detail);
            }
            if let Some(warm) = &report.unreachable_warm_root {
                eprintln!("warm: 보관 뿌리 {}에 닿지 않아 옮긴 날은 올리지 못했습니다", warm.display());
            }
            println!("warm: {}일 올림, {}일 실패", report.uploaded.len(), report.failed.len());
            let data_dir = arguments.data_dir();
            let destination = bucket.destination();
            notify(&data_dir, &report.failing(), |date| upload::is_uploaded(&data_dir, date, &destination));
            exit_of(report.failed.len() + usize::from(report.unreachable_warm_root.is_some()))
        }
        Err(error) => {
            eprintln!("warm: 올릴 수 없습니다: {error}");
            setup_failed(&arguments.data_dir())
        }
    }
}

fn setup_failed(data_dir: &Path) -> ExitCode {
    notify(data_dir, &BTreeSet::from([FailureKey { kind: FailureKind::Setup, date: None }]), |_| false);
    ExitCode::FAILURE
}

fn notify(data_dir: &Path, failing: &BTreeSet<FailureKey>, resolved: impl Fn(u32) -> bool) {
    let sender = std::env::var_os(ALERT_COMMAND_VARIABLE).map(PathBuf::from).filter(|path| !path.as_os_str().is_empty());
    if let Err(error) = alerts::settle(&upload::receipt_folder(data_dir), sender.as_deref(), failing, resolved) {
        eprintln!("warm: 알림을 보내거나 기록하지 못했습니다: {error}");
    }
}

fn run_cache(raw_arguments: &[String]) -> ExitCode {
    let arguments = match Arguments::parse(raw_arguments, &CACHE_SPEC) {
        Ok(arguments) => arguments,
        Err(error) => {
            eprintln!("warm: {error}");
            return ExitCode::from(2);
        }
    };
    let setting = |option: &str, variable: &str| {
        arguments.value(option).map(std::ffi::OsString::from).or_else(|| std::env::var_os(variable)).filter(|value| !value.is_empty())
    };
    let capacity_gb = match setting("capacity-gb", CACHE_CAPACITY_VARIABLE).map(|text| text.to_str().and_then(|text| text.parse::<u64>().ok())) {
        None => DEFAULT_CAPACITY_GB,
        Some(Some(gigabytes)) if gigabytes > 0 => gigabytes,
        Some(_) => {
            eprintln!("warm: 캐시 용량(--capacity-gb, {CACHE_CAPACITY_VARIABLE})은 1 이상의 정수여야 합니다");
            return ExitCode::from(2);
        }
    };
    let keep_days = match setting("keep-days", LOCAL_KEEP_DAYS_VARIABLE).map(|text| text.to_str().and_then(|text| text.parse::<usize>().ok())) {
        None => None,
        Some(Some(days)) if days > 0 => Some(days),
        Some(_) => {
            eprintln!("warm: 로컬 보관 창(--keep-days, {LOCAL_KEEP_DAYS_VARIABLE})은 1 이상의 정수여야 합니다");
            return ExitCode::from(2);
        }
    };
    let Some(cache) = setting("cache", CACHE_DIR_VARIABLE).map(PathBuf::from) else {
        println!("warm: 캐시 뿌리({CACHE_DIR_VARIABLE})가 비어 있어 아무것도 하지 않습니다");
        return ExitCode::SUCCESS;
    };
    let Some(config) = setting("config", R2_CONFIG_VARIABLE).map(PathBuf::from) else {
        eprintln!("warm: 캐시에는 R2 설정 파일({R2_CONFIG_VARIABLE})이 있어야 합니다");
        return ExitCode::FAILURE;
    };
    let bucket = match R2Bucket::load(&config) {
        Ok(Some(bucket)) => bucket,
        Ok(None) => {
            eprintln!("warm: R2 설정 파일 {}이 없습니다", config.display());
            return ExitCode::FAILURE;
        }
        Err(error) => {
            eprintln!("warm: R2 설정을 읽을 수 없습니다: {error}");
            return ExitCode::FAILURE;
        }
    };
    let capacity = capacity_gb.saturating_mul(BYTES_PER_GB);
    let data_dir = arguments.data_dir();
    let outcome = tokio::runtime::Builder::new_current_thread().enable_all().build().and_then(|runtime| {
        runtime.block_on(async {
            let synced = sync_cache(&data_dir, &cache, &config, &bucket, capacity).await?;
            let trimmed = match keep_days {
                Some(keep_days) => Some(trim_local_days(&data_dir, &bucket, keep_days).await?),
                None => None,
            };
            Ok((synced, trimmed))
        })
    });
    match outcome {
        Ok((report, trimmed)) => {
            for (date, detail) in &report.failed {
                eprintln!("warm: {date} 캐시에 더하지 못했습니다: {detail}");
            }
            println!(
                "warm: {}일 더함, {}일 실패, {}개 비움, 캐시 {}바이트",
                report.added.len(),
                report.failed.len(),
                report.evicted_files,
                report.held_bytes
            );
            let kept_back = trimmed.map_or(0, |trimmed| {
                for (date, detail) in &trimmed.failed {
                    eprintln!("warm: {date} 로컬에서 지우지 못했습니다: {detail}");
                }
                println!("warm: 로컬 {}일 지움, {}일 남은 삭제 마저 함, {}일 실패", trimmed.removed.len(), trimmed.cleaned.len(), trimmed.failed.len());
                trimmed.failed.len()
            });
            exit_of(report.failed.len() + kept_back)
        }
        Err(error) => {
            eprintln!("warm: 캐시를 맞출 수 없습니다: {error}");
            ExitCode::FAILURE
        }
    }
}

fn archive_root(data_dir: &Path) -> Option<PathBuf> {
    warm_root(data_dir).filter(|root| !is_cache_root(root))
}

fn listed_days(data_dir: &Path, action: Action) -> std::io::Result<Vec<u32>> {
    let mut days: BTreeSet<u32> = list_complete_days(data_dir)?.into_iter().collect();
    if let (Action::Verify, Some(warm)) = (action, archive_root(data_dir)) {
        if !warm.join(WARM_ROOT_MARK_FILE_NAME).is_file() {
            return Err(std::io::Error::other(format!("보관 뿌리 {}에 닿지 않아 옮긴 날을 셀 수 없습니다", warm.display())));
        }
        days.extend(days_in(&warm)?.iter().filter_map(|day| day.parse::<u32>().ok()));
    }
    Ok(days.into_iter().collect())
}

fn root_holding(data_dir: &Path, date: u32) -> PathBuf {
    if store_dir(data_dir, date).is_dir() {
        return data_dir.to_path_buf();
    }
    archive_root(data_dir).filter(|warm| store_dir(warm, date).is_dir()).unwrap_or_else(|| data_dir.to_path_buf())
}

fn parse_date(text: &str) -> Option<u32> {
    if text.starts_with('0') {
        return None;
    }
    domain::KstDate::parse_yyyymmdd(text)?;
    text.parse().ok()
}

fn fill_manifests(data_dir: &Path, dates: &[u32]) -> ExitCode {
    let (mut written, mut present, mut failed) = (0usize, 0usize, 0usize);
    for &date in dates {
        match fill_manifest(data_dir, date) {
            Ok(ManifestOutcome::Written) => written += 1,
            Ok(ManifestOutcome::Present) => present += 1,
            Err(error) => {
                eprintln!("warm: {date} 목록을 쓰지 못했습니다: {error}");
                failed += 1;
            }
        }
    }
    println!("warm: 목록 {written}일 씀, {present}일 이미 있음, {failed}일 실패");
    exit_of(failed)
}

fn verify_days(data_dir: &Path, dates: &[u32]) -> ExitCode {
    let (mut passed, mut failed) = (0usize, 0usize);
    for &date in dates {
        let root = root_holding(data_dir, date);
        match require_sealed(&root, date).and_then(|()| check_manifest(&store_dir(&root, date), date)) {
            Ok(differences) if differences.is_empty() => passed += 1,
            Ok(differences) => {
                for difference in &differences {
                    eprintln!("warm: {date} {difference}");
                }
                failed += 1;
            }
            Err(error) => {
                eprintln!("warm: {date} 대조하지 못했습니다: {error}");
                failed += 1;
            }
        }
    }
    println!("warm: 대조 {passed}일 통과, {failed}일 실패");
    exit_of(failed)
}

fn exit_of(failed: usize) -> ExitCode {
    if failed == 0 { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
