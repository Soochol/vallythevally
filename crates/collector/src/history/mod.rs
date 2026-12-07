use std::process::ExitCode;

use domain::IndexCode;
use server::api::Market;
use server::market_overview::sector_taxonomy::tracked_sector_codes;

pub mod adjust;
pub mod answer;
pub mod backfill;
pub mod backfill_plan;
pub mod client;
pub mod config;
pub mod fetch;
pub mod nightly;
pub mod run;
pub mod schedule;
pub mod status;
pub mod wire;

pub const ROWS_PER_PAGE_KA90004: usize = 50;
pub const ROWS_PER_PAGE_KA10086: usize = 20;
pub const ROWS_PER_PAGE_KA10060: usize = 100;
pub const ROWS_PER_PAGE_KA10066: usize = 100;
pub const ROWS_PER_PAGE_KA20005: usize = 900;
pub const DEFAULT_MAX_IN_FLIGHT: usize = 12;
pub const INDEX_CODES: [IndexCode; 3] = [IndexCode::KOSPI, IndexCode::KOSDAQ, IndexCode::KOSPI200];
pub const SECTOR_DAILY_MIN_DAYS: usize = 20;
pub const SECTOR_DAILY_TARGET_DAYS: usize = 60;

pub fn sector_index_codes() -> Vec<IndexCode> {
    tracked_sector_codes(Market::Kospi)
        .chain(tracked_sector_codes(Market::Kosdaq))
        .map(|code| IndexCode::parse(code).expect("업종 분류 표 코드는 3자리 숫자다"))
        .collect()
}

const USAGE: &str = "사용법: collector history <run|status> [...]";

pub fn run(arguments: &[String]) -> ExitCode {
    let Some((subcommand, rest)) = arguments.split_first() else {
        eprintln!("history: {USAGE}");
        return ExitCode::from(2);
    };
    match subcommand.as_str() {
        "run" => run::run(rest),
        "status" => status::run_status(rest),
        unknown => {
            eprintln!("history: 알 수 없는 하위 명령입니다: {unknown}. {USAGE}");
            ExitCode::from(2)
        }
    }
}
