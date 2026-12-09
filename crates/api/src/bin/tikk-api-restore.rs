use api::store::{restore_database, verify_database};
use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "쓰는 법: tikk-api-restore check <저장 파일> | tikk-api-restore restore <백업 파일> <새 저장 파일>";

async fn run(args: &[String]) -> Result<String, String> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["check", database] => {
            let verified = verify_database(&PathBuf::from(database)).await.map_err(|error| error.to_string())?;
            Ok(format!("검증 통과: 계정 {}개, 감사 {}줄, 삭제 중인 계정 {}개", verified.accounts, verified.audit_records, verified.closing_accounts))
        }
        ["restore", backup, target] => {
            let verified = restore_database(&PathBuf::from(backup), &PathBuf::from(target)).await.map_err(|error| error.to_string())?;
            Ok(format!("복구 파일을 만들었습니다: {target} (계정 {}개, 감사 {}줄 검증, 장부·문서 순번을 올림)", verified.accounts, verified.audit_records))
        }
        _ => Err(USAGE.to_owned()),
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args).await {
        Ok(done) => {
            println!("{done}");
            ExitCode::SUCCESS
        }
        Err(reason) => {
            eprintln!("{reason}");
            ExitCode::FAILURE
        }
    }
}
