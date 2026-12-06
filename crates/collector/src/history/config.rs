use std::path::{Path, PathBuf};

use crate::args::{ArgSpec, Arguments};
use crate::collect::config::{Variables, default_state_folder};
use crate::history::DEFAULT_MAX_IN_FLIGHT;
use crate::supervise::QUERY_SOCKET_FILE_NAME;

pub const STATUS_FILE_NAME: &str = "history-status.json";

pub const RUN_SPEC: ArgSpec = ArgSpec {
    value_options: &["db", "shared", "state", "query-socket", "screener-copy", "max-in-flight"],
    flag_options: &[],
};

pub const STATUS_SPEC: ArgSpec = ArgSpec {
    value_options: &["state"],
    flag_options: &["json"],
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunConfig {
    pub db_path: PathBuf,
    pub data_dir: PathBuf,
    pub shared_dir: PathBuf,
    pub state_dir: PathBuf,
    pub query_socket: PathBuf,
    pub screener_copy: Option<PathBuf>,
    pub max_in_flight: usize,
}

impl RunConfig {
    pub fn load(arguments: &Arguments, process: &Variables) -> Result<RunConfig, String> {
        let db_path = arguments.value("db").map(PathBuf::from).ok_or("--db <히스토리 DB 파일>이 필요합니다")?;
        let data_dir = arguments.data_dir();
        let shared_dir = arguments.value("shared").map_or_else(|| data_dir.join("shared"), PathBuf::from);
        let state_dir = load_state_dir(arguments, process)?;
        let query_socket = arguments.value("query-socket").map_or_else(|| state_dir.join(QUERY_SOCKET_FILE_NAME), PathBuf::from);
        let screener_copy = arguments.value("screener-copy").map(PathBuf::from);
        let max_in_flight = match arguments.value("max-in-flight") {
            None => DEFAULT_MAX_IN_FLIGHT,
            Some(raw) => {
                let parsed: usize = raw.parse().map_err(|_| format!("--max-in-flight가 양의 정수가 아닙니다: {raw}"))?;
                if parsed == 0 {
                    return Err("--max-in-flight는 1 이상이어야 합니다".to_owned());
                }
                parsed
            }
        };
        Ok(RunConfig {
            db_path,
            data_dir,
            shared_dir,
            state_dir,
            query_socket,
            screener_copy,
            max_in_flight,
        })
    }
}

pub fn load_state_dir(arguments: &Arguments, process: &Variables) -> Result<PathBuf, String> {
    match arguments.value("state") {
        Some(folder) => Ok(PathBuf::from(folder)),
        None => default_state_folder(process).map_err(|error| error.to_string()),
    }
}

pub fn status_file_path(state_dir: &Path) -> PathBuf {
    state_dir.join(STATUS_FILE_NAME)
}

pub fn load_status_path(arguments: &Arguments, process: &Variables) -> Result<PathBuf, String> {
    Ok(status_file_path(&load_state_dir(arguments, process)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_args(tokens: &[&str], spec: &ArgSpec) -> Arguments {
        let owned: Vec<String> = tokens.iter().map(|token| (*token).to_owned()).collect();
        Arguments::parse(&owned, spec).unwrap()
    }

    fn process_with_state(home: &str) -> Variables {
        let mut vars = Variables::new();
        vars.insert("XDG_STATE_HOME".to_owned(), home.to_owned());
        vars
    }

    #[test]
    fn requires_db_option() {
        let args = parse_args(&[], &RUN_SPEC);
        let err = RunConfig::load(&args, &process_with_state("/tmp/state")).unwrap_err();
        assert!(err.contains("--db"), "{err}");
    }

    #[test]
    fn loads_defaults_from_data_and_state() {
        let args = parse_args(&["--db", "/var/lib/history.db"], &RUN_SPEC);
        let cfg = RunConfig::load(&args, &process_with_state("/tmp/xdg")).unwrap();
        assert_eq!(cfg.db_path, PathBuf::from("/var/lib/history.db"));
        assert_eq!(cfg.data_dir, PathBuf::from(crate::DEFAULT_DATA_DIR));
        assert_eq!(cfg.shared_dir, PathBuf::from(crate::DEFAULT_DATA_DIR).join("shared"));
        assert_eq!(cfg.state_dir, PathBuf::from("/tmp/xdg/vallythevally/collector"));
        assert_eq!(cfg.query_socket, cfg.state_dir.join(QUERY_SOCKET_FILE_NAME));
        assert_eq!(cfg.screener_copy, None);
        assert_eq!(cfg.max_in_flight, DEFAULT_MAX_IN_FLIGHT);
    }

    #[test]
    fn loads_explicit_options_and_screener_copy() {
        let args = parse_args(
            &[
                "--db",
                "/srv/history.db",
                "--data",
                "/srv/data",
                "--shared",
                "/srv/shared",
                "--state",
                "/srv/state",
                "--query-socket",
                "/run/q.sock",
                "--screener-copy",
                "/srv/screener.copy.duckdb",
                "--max-in-flight",
                "4",
            ],
            &RUN_SPEC,
        );
        let cfg = RunConfig::load(&args, &Variables::new()).unwrap();
        assert_eq!(cfg.db_path, PathBuf::from("/srv/history.db"));
        assert_eq!(cfg.data_dir, PathBuf::from("/srv/data"));
        assert_eq!(cfg.shared_dir, PathBuf::from("/srv/shared"));
        assert_eq!(cfg.state_dir, PathBuf::from("/srv/state"));
        assert_eq!(cfg.query_socket, PathBuf::from("/run/q.sock"));
        assert_eq!(cfg.screener_copy, Some(PathBuf::from("/srv/screener.copy.duckdb")));
        assert_eq!(cfg.max_in_flight, 4);
    }

    #[test]
    fn rejects_zero_or_invalid_max_in_flight() {
        let zero = parse_args(&["--db", "/srv/h.db", "--max-in-flight", "0"], &RUN_SPEC);
        assert!(RunConfig::load(&zero, &process_with_state("/tmp/xdg")).unwrap_err().contains("1 이상"));
        let bad = parse_args(&["--db", "/srv/h.db", "--max-in-flight", "abc"], &RUN_SPEC);
        assert!(RunConfig::load(&bad, &process_with_state("/tmp/xdg")).unwrap_err().contains("양의 정수"));
    }

    #[test]
    fn parses_status_options_and_resolves_status_path() {
        let args = parse_args(&["--state", "/srv/state", "--json"], &STATUS_SPEC);
        assert!(args.flag("json"));
        let path = load_status_path(&args, &Variables::new()).unwrap();
        assert_eq!(path, PathBuf::from("/srv/state").join(STATUS_FILE_NAME));

        let default_args = parse_args(&[], &STATUS_SPEC);
        assert!(!default_args.flag("json"));
        let default_path = load_status_path(&default_args, &process_with_state("/tmp/xdg")).unwrap();
        assert_eq!(default_path, PathBuf::from("/tmp/xdg/vallythevally/collector").join(STATUS_FILE_NAME));
    }
}
