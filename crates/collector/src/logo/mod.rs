use std::process::ExitCode;

pub mod config;
pub mod run;

const USAGE: &str = "사용법: collector logo run [--data <폴더>] [--shared <폴더>]";

pub fn run(raw_arguments: &[String]) -> ExitCode {
    let Some((subcommand, rest)) = raw_arguments.split_first() else {
        eprintln!("logo: {USAGE}");
        return ExitCode::from(2);
    };
    match subcommand.as_str() {
        "run" => run::run(rest),
        unknown => {
            eprintln!("logo: 알 수 없는 하위 명령입니다: {unknown}. {USAGE}");
            ExitCode::from(2)
        }
    }
}
