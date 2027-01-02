mod evidence;
mod rules;

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use browser_contract::{IntradaySectorsDay, KstDate as ContractDate, LeadingSectorMember, SymbolCode, UnixSeconds};
use domain::{KstDate, KstTime, SESSION_CLOSE, SESSION_OPEN};
use market_time::Clock;
use server::calendar::is_trading_day;
use shared_data::leading_sectors::{INTRADAY_SECTORS_FOLDER, intraday_path, read_intraday};
use shared_data::{Board, CollectorPaths, DataKind, SnapshotBody, SnapshotRow, SymbolsBody};

use crate::args::{ArgSpec, Arguments};
use crate::collect::start::init_logging;
use crate::fs_util::write_atomically;
use crate::shared::move_reasons::load_recommended_themes;

use evidence::Evidence;
use rules::{ChangeRecord, QuotedTheme, next_sectors};

const USAGE: &str = "사용법: collector leading-sectors now|settle [--data <폴더>] [--shared <폴더>] [--theme-words <파일>] (settle은 --date YYYYMMDD)";
const NOW_SPEC: ArgSpec = ArgSpec { value_options: &["shared", "theme-words"], flag_options: &[] };
const SETTLE_SPEC: ArgSpec = ArgSpec { value_options: &["shared", "theme-words", "date"], flag_options: &[] };
const LATE_ANSWER_SECS: i64 = 10 * 60;

pub struct SectorFinder {
    paths: CollectorPaths,
    shared_dir: PathBuf,
    theme_words: Option<PathBuf>,
    snapshot: Board<SnapshotBody>,
    symbols: Board<SymbolsBody>,
}

fn session_open(date: KstDate) -> KstTime {
    KstTime::from_kst_civil(date, SESSION_OPEN)
}

fn session_close(date: KstDate) -> KstTime {
    KstTime::from_kst_civil(date, SESSION_CLOSE)
}

fn member_of(row: &SnapshotRow, name: String) -> LeadingSectorMember {
    let rate = |won: u64| (won as f64 / row.base_won as f64 - 1.0) * 100.0;
    LeadingSectorMember {
        symbol: SymbolCode(row.code.clone()),
        name,
        price: row.current_won as f64,
        change_rate: rate(row.current_won),
        high_rate: rate(row.high_won),
        traded_million_won: row.traded_million_won,
    }
}

impl SectorFinder {
    pub fn new(hoga_dir: PathBuf, shared_dir: PathBuf, theme_words: Option<PathBuf>) -> Self {
        Self {
            paths: CollectorPaths::new(Some(hoga_dir), Some(shared_dir.clone())),
            shared_dir,
            theme_words,
            snapshot: Board::new(DataKind::SnapshotCombined),
            symbols: Board::new(DataKind::Symbols),
        }
    }

    pub fn tick(&self, now: KstTime) -> io::Result<()> {
        let today = now.kst_date();
        if now < session_open(today) || now > session_close(today).plus_secs(LATE_ANSWER_SECS) || !is_trading_day(&self.paths, today) {
            return Ok(());
        }
        self.find(now)
    }

    fn find(&self, now: KstTime) -> io::Result<()> {
        let today = now.kst_date();
        let Some((as_of, themes)) = self.quoted_themes(today) else {
            return Ok(());
        };
        let path = intraday_path(&self.shared_dir, today);
        let held = match read_intraday(&path) {
            Ok(day) => day.sectors,
            Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error),
        };
        let evidence = Evidence::load(&self.shared_dir, today, self.theme_words.as_deref());
        let (sectors, changes) = next_sectors(held, themes, &evidence, UnixSeconds(now.unix()));
        self.record(today, &changes)?;
        let day = IntradaySectorsDay { date: ContractDate(today), as_of, sectors };
        write_atomically(&path, &serde_json::to_vec(&day).map_err(io::Error::other)?)
    }

    fn quoted_themes(&self, today: KstDate) -> Option<(UnixSeconds, Vec<QuotedTheme>)> {
        self.snapshot.poll(&self.shared_dir);
        self.symbols.poll(&self.shared_dir);
        let date = today.yyyymmdd();
        let snapshot = self.snapshot.current().filter(|loaded| loaded.header.observation_date == date)?;
        let symbols = self.symbols.current()?;
        let names: HashMap<&str, &str> = symbols.body.rows.iter().map(|row| (row.code.as_str(), row.name.as_str())).collect();
        let rows: HashMap<&str, &SnapshotRow> = snapshot.body.stocks.iter().filter(|row| row.day == date && row.base_won > 0 && row.current_won > 0).map(|row| (row.code.as_str(), row)).collect();
        let themes = load_recommended_themes(&self.shared_dir, None)
            .into_iter()
            .map(|theme| QuotedTheme {
                members: theme
                    .members
                    .iter()
                    .filter_map(|code| rows.get(code.as_str()).map(|row| member_of(row, names.get(code.as_str()).copied().unwrap_or(code).to_owned())))
                    .collect(),
                name: theme.name,
            })
            .filter(|theme| !theme.members.is_empty())
            .collect();
        Some((UnixSeconds(snapshot.header.as_of), themes))
    }

    fn record(&self, today: KstDate, changes: &[ChangeRecord]) -> io::Result<()> {
        if changes.is_empty() {
            return Ok(());
        }
        let folder = self.shared_dir.join(INTRADAY_SECTORS_FOLDER);
        std::fs::create_dir_all(&folder)?;
        let mut lines = String::new();
        for change in changes {
            tracing::info!(sector = %change.sector, change = ?change.change, "장중 주도섹터가 바뀌었습니다");
            lines.push_str(&serde_json::to_string(change).map_err(io::Error::other)?);
            lines.push('\n');
        }
        OpenOptions::new().create(true).append(true).open(folder.join(format!("{}.changes.jsonl", today.yyyymmdd())))?.write_all(lines.as_bytes())
    }
}

fn finder_of(arguments: &Arguments) -> SectorFinder {
    let hoga_dir = arguments.data_dir();
    let shared_dir = arguments.value("shared").map(PathBuf::from).unwrap_or_else(|| hoga_dir.join("shared"));
    SectorFinder::new(hoga_dir, shared_dir, arguments.value("theme-words").map(PathBuf::from))
}

fn refused(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("leading-sectors: {message}");
    ExitCode::from(2)
}

pub fn run(raw_arguments: &[String]) -> ExitCode {
    match raw_arguments.split_first() {
        Some((command, rest)) if command == "now" => match Arguments::parse(rest, &NOW_SPEC) {
            Ok(arguments) => find_at(&finder_of(&arguments), Clock::system().now()),
            Err(error) => refused(error),
        },
        Some((command, rest)) if command == "settle" => match Arguments::parse(rest, &SETTLE_SPEC) {
            Ok(arguments) => settle(&arguments),
            Err(error) => refused(error),
        },
        _ => refused(USAGE),
    }
}

fn settle(arguments: &Arguments) -> ExitCode {
    let Some(date) = arguments.value("date").and_then(KstDate::parse_yyyymmdd) else {
        return refused("--date에 YYYYMMDD를 적습니다");
    };
    let finder = finder_of(arguments);
    find_at(&finder, session_close(date))
}

fn find_at(finder: &SectorFinder, at: KstTime) -> ExitCode {
    init_logging();
    match finder.tick(at) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("leading-sectors: {error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use market_time::kst;
    use serde_json::json;
    use shared_data::{Header, write_snapshot};

    use super::*;

    fn write_quotes(shared: &Path, day: KstDate, current: [u64; 3]) {
        let row = |code: &str, current_won: u64| SnapshotRow { code: code.into(), day: day.yyyymmdd(), current_won, base_won: 1_000, open_won: 1_000, high_won: 1_100, low_won: 1_000, volume: 1, traded_million_won: 1, traded_at: None };
        let stocks = vec![row("000001", current[0]), row("000002", current[1]), row("000003", current[2])];
        let body = SnapshotBody { closing: false, requested: 3, missing: 0, stocks, indices: Vec::new() };
        write_snapshot(shared, Header::new(DataKind::SnapshotCombined, day, 1, 1, Vec::new()), body).unwrap();
    }

    fn prepared(day: KstDate) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        write_snapshot(dir.path(), Header::new(DataKind::Symbols, day, 1, 1, Vec::new()), SymbolsBody { rows: Vec::new() }).unwrap();
        let catalog = json!({"version": 1, "updatedAtMs": 1, "themes": [{"id": "t-1", "name": "로봇", "symbols": ["000001", "000002", "000003"]}]});
        std::fs::write(dir.path().join("recommended-themes.json"), catalog.to_string()).unwrap();
        dir
    }

    #[test]
    fn each_run_continues_the_day_and_nothing_is_written_outside_market_hours() {
        let day = KstDate::new(2026, 11, 9).unwrap();
        let dir = prepared(day);
        let finder = || SectorFinder::new(dir.path().to_path_buf(), dir.path().to_path_buf(), None);
        write_quotes(dir.path(), day, [1_090, 1_080, 1_070]);
        let path = intraday_path(dir.path(), day);
        finder().tick(kst(day, 7, 59, 0)).unwrap();
        finder().tick(kst(day, 20, 11, 0)).unwrap();
        finder().tick(kst(KstDate::new(2026, 11, 8).unwrap(), 10, 0, 0)).unwrap();
        assert!(!path.exists());

        finder().tick(kst(day, 8, 0, 0)).unwrap();
        let first = read_intraday(&path).unwrap();
        assert_eq!((first.sectors.len(), first.sectors[0].reason.is_none(), first.sectors[0].since.0), (1, true, kst(day, 8, 0, 0).unix()));
        write_quotes(dir.path(), day, [1_200, 1_080, 1_070]);
        finder().tick(kst(day, 20, 1, 0)).unwrap();
        let last = read_intraday(&path).unwrap();
        assert_eq!((last.sectors[0].since, last.sectors[0].members[0].price), (first.sectors[0].since, 1_200.0));
        let changes = std::fs::read_to_string(dir.path().join(INTRADAY_SECTORS_FOLDER).join("20261109.changes.jsonl")).unwrap();
        assert_eq!(changes.lines().count(), 1, "{changes}");
    }
}