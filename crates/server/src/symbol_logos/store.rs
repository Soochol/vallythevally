use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use domain::{KstDate, StockCode};
use serde::{Deserialize, Serialize};

pub const LOGO_FOLDER: &str = "symbol-logos";
pub const HIDDEN_FILE: &str = "hidden.txt";
const FILES_FOLDER: &str = "files";
const ATTEMPTS_FILE: &str = "attempts.json";
const HIDE_ALL: &str = "*";
pub(super) const RECHECK_DAYS: i64 = 30;

#[derive(Debug, Clone)]
pub struct LogoFolder {
    root: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Hidden {
    All,
    Symbols(HashSet<StockCode>),
}

impl Hidden {
    pub(super) fn hides(&self, code: StockCode) -> bool {
        match self {
            Hidden::All => true,
            Hidden::Symbols(codes) => codes.contains(&code) || common_share_of(code).is_some_and(|common| codes.contains(&common)),
        }
    }

    fn parse(text: &str) -> Hidden {
        let mut codes = HashSet::new();
        for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
            if line == HIDE_ALL {
                return Hidden::All;
            }
            match StockCode::parse(line) {
                Ok(code) => {
                    codes.insert(code);
                }
                Err(_) => tracing::warn!(line, "종목 로고 숨김 목록에 종목코드가 아닌 줄이 있습니다"),
            }
        }
        Hidden::Symbols(codes)
    }
}

fn common_share_of(code: StockCode) -> Option<StockCode> {
    if !code.is_preferred_code() {
        return None;
    }
    StockCode::parse(&format!("{}0", &code.as_str()[..5])).ok()
}

impl LogoFolder {
    pub fn in_shared(shared_dir: &Path) -> LogoFolder {
        LogoFolder { root: shared_dir.join(LOGO_FOLDER) }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn file(&self, code: StockCode) -> PathBuf {
        self.root.join(FILES_FOLDER).join(format!("{}.svg", code.as_str()))
    }

    pub(super) fn hidden(&self) -> Hidden {
        match fs::read_to_string(self.root.join(HIDDEN_FILE)) {
            Ok(text) => Hidden::parse(&text),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Hidden::Symbols(HashSet::new()),
            Err(error) => {
                tracing::error!(%error, "종목 로고 숨김 목록을 읽지 못해 모든 로고를 숨깁니다");
                Hidden::All
            }
        }
    }

    pub fn read_shown(&self, codes: &[StockCode]) -> Vec<(StockCode, String)> {
        let hidden = self.hidden();
        codes.iter().filter(|code| !hidden.hides(**code)).filter_map(|code| self.read_own_or_common(*code).map(|svg| (*code, svg))).collect()
    }

    fn read_own_or_common(&self, code: StockCode) -> Option<String> {
        self.read_file(code).or_else(|| self.read_file(common_share_of(code)?))
    }

    fn read_file(&self, code: StockCode) -> Option<String> {
        match fs::read_to_string(self.file(code)) {
            Ok(svg) => Some(svg),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => {
                tracing::warn!(symbol = code.as_str(), %error, "저장된 종목 로고를 읽지 못했습니다");
                None
            }
        }
    }

    pub(super) fn save_logo(&self, code: StockCode, svg: &str) -> io::Result<()> {
        write_atomically(&self.file(code), svg.as_bytes())
    }

    pub(super) fn load_attempts(&self) -> Attempts {
        match fs::read(self.root.join(ATTEMPTS_FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                tracing::warn!(%error, "종목 로고 시도 기록을 읽지 못했습니다. 비어 있는 것으로 봅니다");
                Attempts::default()
            }),
            Err(_) => Attempts::default(),
        }
    }

    pub(super) fn save_attempts(&self, attempts: &Attempts) -> io::Result<()> {
        write_atomically(&self.root.join(ATTEMPTS_FILE), &serde_json::to_vec(attempts)?)
    }
}

fn write_atomically(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let folder = path.parent().expect("쓰는 경로에는 폴더가 있다");
    let name = path.file_name().and_then(|name| name.to_str()).expect("쓰는 이름은 ASCII다");
    fs::create_dir_all(folder)?;
    let temporary = folder.join(format!(".{name}.tmp-{}", std::process::id()));
    let written = File::create(&temporary).and_then(|mut file| file.write_all(bytes).and_then(|()| file.sync_all()));
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    fs::rename(&temporary, path)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum AttemptOutcome {
    Stored,
    Missing,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Attempt {
    day: String,
    outcome: AttemptOutcome,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Attempts {
    stopped_on: Option<String>,
    symbols: BTreeMap<String, Attempt>,
}

impl Attempts {
    pub(super) fn record(&mut self, code: StockCode, day: KstDate, outcome: AttemptOutcome) {
        self.symbols.insert(code.as_str().to_owned(), Attempt { day: day.yyyymmdd(), outcome });
    }

    pub(super) fn stop(&mut self, day: KstDate) {
        self.stopped_on = Some(day.yyyymmdd());
    }

    pub(super) fn is_stopped_on(&self, day: KstDate) -> bool {
        self.stopped_on.as_deref() == Some(day.yyyymmdd().as_str())
    }

    pub(super) fn is_due(&self, code: StockCode, today: KstDate) -> bool {
        let Some(attempt) = self.symbols.get(code.as_str()) else { return true };
        let Some(day) = KstDate::parse_yyyymmdd(&attempt.day) else { return true };
        match attempt.outcome {
            AttemptOutcome::Failed => day < today,
            AttemptOutcome::Stored | AttemptOutcome::Missing => day.add_days(RECHECK_DAYS) <= today,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(text: &str) -> StockCode {
        StockCode::parse(text).unwrap()
    }

    fn shown(folder: &LogoFolder, codes: &[&str]) -> Vec<(String, String)> {
        let codes: Vec<StockCode> = codes.iter().map(|text| code(text)).collect();
        folder.read_shown(&codes).into_iter().map(|(code, svg)| (code.as_str().to_owned(), svg)).collect()
    }

    fn folder_with(logos: &[(&str, &str)]) -> (tempfile::TempDir, LogoFolder) {
        let shared = tempfile::tempdir().unwrap();
        let folder = LogoFolder::in_shared(shared.path());
        for (symbol, svg) in logos {
            folder.save_logo(code(symbol), svg).unwrap();
        }
        (shared, folder)
    }

    #[test]
    fn a_preferred_share_without_its_own_logo_borrows_the_common_share_logo() {
        let (_shared, folder) = folder_with(&[("005930", "common"), ("005385", "own"), ("005380", "other")]);
        assert_eq!(shown(&folder, &["005935", "005385", "00088K", "000660"]), [("005935".into(), "common".into()), ("005385".into(), "own".into())]);
    }

    #[test]
    fn hiding_a_common_share_hides_its_preferred_shares_and_a_star_hides_everything() {
        let (_shared, folder) = folder_with(&[("005930", "a"), ("005935", "b"), ("000660", "c")]);
        fs::write(folder.root().join(HIDDEN_FILE), "005930\n\n").unwrap();
        assert_eq!(shown(&folder, &["005930", "005935", "000660"]), [("000660".into(), "c".into())]);
        fs::write(folder.root().join(HIDDEN_FILE), "*\n").unwrap();
        assert!(shown(&folder, &["005930", "000660"]).is_empty());
    }

    #[test]
    fn an_unreadable_hidden_list_hides_every_logo() {
        let (_shared, folder) = folder_with(&[("005930", "a")]);
        fs::create_dir(folder.root().join(HIDDEN_FILE)).unwrap();
        assert!(shown(&folder, &["005930"]).is_empty());
    }

    #[test]
    fn found_and_missing_logos_wait_thirty_days_and_failures_wait_one() {
        let first = KstDate::new(2026, 11, 2).unwrap();
        let mut attempts = Attempts::default();
        attempts.record(code("005930"), first, AttemptOutcome::Stored);
        attempts.record(code("000660"), first, AttemptOutcome::Missing);
        attempts.record(code("035420"), first, AttemptOutcome::Failed);
        for symbol in ["005930", "000660"] {
            assert!(!attempts.is_due(code(symbol), first.add_days(29)), "{symbol}");
            assert!(attempts.is_due(code(symbol), first.add_days(30)), "{symbol}");
        }
        assert!(!attempts.is_due(code("035420"), first));
        assert!(attempts.is_due(code("035420"), first.add_days(1)));
        assert!(attempts.is_due(code("051910"), first));
    }
}
