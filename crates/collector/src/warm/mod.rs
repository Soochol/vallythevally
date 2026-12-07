use std::path::Path;
use std::process::ExitCode;

use crate::args::{ArgSpec, Arguments};
use crate::finalize::{ManifestOutcome, check_manifest, fill_manifest, list_complete_days, require_sealed, store_dir};

const USAGE: &str = "사용법: collector warm <manifest|verify> [--data <폴더>] [--date YYYYMMDD]";

const SPEC: ArgSpec = ArgSpec { value_options: &["date"], flag_options: &[] };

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
        None => match list_complete_days(&data_dir) {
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
        match require_sealed(data_dir, date).and_then(|()| check_manifest(&store_dir(data_dir, date), date)) {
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
