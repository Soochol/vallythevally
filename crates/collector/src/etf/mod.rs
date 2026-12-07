use std::process::ExitCode;

pub mod config;
pub mod run;
pub mod symbols;

const USAGE: &str = "사용법: collector etf run --pdf-dir <폴더> --shares-dir <폴더> [--data <폴더>] [--shared <폴더>] [--krx-key <파일>] [--backfill-days <일수>]";

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let Some((subcommand, rest)) = raw_arguments.split_first() else {
        eprintln!("etf: {USAGE}");
        return ExitCode::from(2);
    };
    match subcommand.as_str() {
        "run" => run::run(rest),
        unknown => {
            eprintln!("etf: 알 수 없는 하위 명령입니다: {unknown}. {USAGE}");
            ExitCode::from(2)
        }
    }
}
