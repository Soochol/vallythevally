use std::path::{Path, PathBuf};

use server::collector::telegram::{Telegram, default_path as default_telegram_path};

use crate::args::{ArgSpec, Arguments};
use crate::collect::config::{Variables, default_state_folder};
use crate::financials::config::official_or_loopback;
use crate::supervise::QUERY_SOCKET_FILE_NAME;

pub const SOCKET_FILE_NAME: &str = "screener.sock";

pub const RUN_SPEC: ArgSpec = ArgSpec {
    value_options: &["db", "copy", "shared", "state", "query-socket", "telegram", "telegram-api", "duckdb-threads"],
    flag_options: &[],
};

pub const COMMAND_SPEC: ArgSpec = ArgSpec {
    value_options: &["state"],
    flag_options: &["json", "full"],
};

pub struct RunConfig {
    pub database: PathBuf,
    pub copy_path: PathBuf,
    pub shared_dir: PathBuf,
    pub state_folder: PathBuf,
    pub query_socket: PathBuf,
    pub telegram: Option<Telegram>,
    pub duckdb_threads: usize,
}

impl RunConfig {
    pub fn load(arguments: &Arguments, process: &Variables) -> Result<RunConfig, String> {
        let database = arguments.value("db").map(PathBuf::from).ok_or("--db <스크리너 DB 파일>이 필요합니다")?;
        let copy_path = arguments.value("copy").map(PathBuf::from).ok_or("--copy <사본 DB 파일>이 필요합니다")?;
        if database == copy_path {
            return Err("--db와 --copy는 서로 다른 파일이어야 합니다".to_owned());
        }
        let shared_dir = arguments.value("shared").map_or_else(|| arguments.data_dir().join("shared"), PathBuf::from);
        let state_folder = match arguments.value("state") {
            Some(folder) => PathBuf::from(folder),
            None => default_state_folder(process).map_err(|error| error.to_string())?,
        };
        let query_socket = arguments.value("query-socket").map_or_else(|| state_folder.join(QUERY_SOCKET_FILE_NAME), PathBuf::from);
        let duckdb_threads = match arguments.value("duckdb-threads") {
            None => server::config::default_duckdb_threads(),
            Some(raw) => {
                let parsed: usize = raw.parse().map_err(|_| format!("--duckdb-threads가 양의 정수가 아닙니다: {raw}"))?;
                if parsed == 0 {
                    return Err("--duckdb-threads는 1 이상이어야 합니다".to_owned());
                }
                server::config::normalize_duckdb_threads(parsed)
            }
        };
        Ok(RunConfig {
            database,
            copy_path,
            shared_dir,
            state_folder,
            query_socket,
            telegram: load_telegram(arguments, process)?,
            duckdb_threads,
        })
    }
}

fn load_telegram(arguments: &Arguments, process: &Variables) -> Result<Option<Telegram>, String> {
    let default = || process.get("HOME").filter(|home| !home.is_empty()).map(|home| default_telegram_path(Path::new(home)));
    let Some(path) = arguments.value("telegram").map(PathBuf::from).or_else(default) else { return Ok(None) };
    let loaded = match arguments.value("telegram-api") {
        Some(api) => Telegram::load_at(&path, &official_or_loopback("telegram-api", Some(api), server::collector::telegram::DEFAULT_API)?),
        None => Telegram::load(&path),
    };
    loaded.map_err(|error| error.to_string())
}

pub fn socket_path(arguments: &Arguments, process: &Variables) -> Result<PathBuf, String> {
    let folder = match arguments.value("state") {
        Some(folder) => PathBuf::from(folder),
        None => default_state_folder(process).map_err(|error| error.to_string())?,
    };
    Ok(folder.join(SOCKET_FILE_NAME))
}
