use api::store::migrate_postgres;
use std::path::PathBuf;
use std::process::ExitCode;

const URL_VARIABLE: &str = "TIKK_API_DATABASE_URL";
const USAGE: &str = "쓰는 법: tikk-api-migrate [--from <Postgres URL>] --to <새 저장 파일의 절대 경로>. --from을 빼면 TIKK_API_DATABASE_URL을 환경변수나 TIKK_API_ENV_FILE에서 읽습니다";

fn arguments(args: &[String]) -> Result<(Option<String>, PathBuf), String> {
    let mut from = None;
    let mut to = None;
    for pair in args.chunks(2) {
        match pair {
            [flag, value] if flag == "--from" => from = Some(value.clone()),
            [flag, value] if flag == "--to" => to = Some(PathBuf::from(value)),
            _ => return Err(USAGE.to_owned()),
        }
    }
    let to = to.filter(|path| path.is_absolute()).ok_or(USAGE)?;
    Ok((from, to))
}

fn configured_url() -> Result<String, String> {
    let mut values = service_env::load_values("TIKK_API_ENV_FILE", "TIKK_API_")?;
    values.remove(URL_VARIABLE).filter(|url| !url.is_empty()).ok_or_else(|| USAGE.to_owned())
}

async fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (from, to) = arguments(&args)?;
    let from = match from {
        Some(url) => url,
        None => configured_url()?,
    };
    let migrated = migrate_postgres(&from, &to).await.map_err(|error| error.to_string())?;
    for (table, rows) in &migrated.rows {
        println!("{table}: {rows}줄");
    }
    println!("검증 통과: 계정 {}개, 감사 {}줄. 새 저장 파일: {}", migrated.verified.accounts, migrated.verified.audit_records, to.display());
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("{reason}");
            ExitCode::FAILURE
        }
    }
}
