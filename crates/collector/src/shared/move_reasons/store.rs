use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use browser_contract::HeatmapThemes;
use contract::heatmap_catalog::HeatmapCatalog;
use domain::{KstDate, Listing, ListingRow, SymbolKind};
use shared_data::{Board, DataKind, Loaded, SnapshotBody, SymbolsBody, ThemesBody};

use super::model::{CommonStockQuote, MoveReasonEvent, ThemeGroup, ThemeSource};
use super::text::StockNameIndex;

pub const MOVE_REASONS_FOLDER: &str = "move-reasons";
pub const RECOMMENDED_THEMES_FILE: &str = "recommended-themes.json";

pub struct LoadedTickInputs {
    pub quotes: HashMap<String, CommonStockQuote>,
    pub themes: Vec<ThemeGroup>,
    pub stock_index: Arc<StockNameIndex>,
}

struct CachedSymbols {
    loaded: Arc<Loaded<SymbolsBody>>,
    stocks: Arc<HashMap<String, String>>,
    index: Arc<StockNameIndex>,
}

pub struct SharedInputs {
    symbols: Board<SymbolsBody>,
    snapshot_combined: Board<SnapshotBody>,
    snapshot_krx: Board<SnapshotBody>,
    kiwoom_themes: Board<ThemesBody>,
    cached_symbols: Option<CachedSymbols>,
}

impl Default for SharedInputs {
    fn default() -> Self {
        Self {
            symbols: Board::new(DataKind::Symbols),
            snapshot_combined: Board::new(DataKind::SnapshotCombined),
            snapshot_krx: Board::new(DataKind::SnapshotKrx),
            kiwoom_themes: Board::new(DataKind::KiwoomThemes),
            cached_symbols: None,
        }
    }
}

impl SharedInputs {
    pub fn poll_day(
        &mut self,
        shared_dir: &Path,
        today: KstDate,
        recommended_override: Option<&Path>,
    ) -> LoadedTickInputs {
        self.symbols.poll(shared_dir);
        let (common_stocks, stock_index) = match self.symbols.current() {
            Some(loaded) => match self.cached_symbols.as_ref() {
                Some(cached) if Arc::ptr_eq(&cached.loaded, &loaded) => (Arc::clone(&cached.stocks), Arc::clone(&cached.index)),
                _ => {
                    let stocks = Arc::new(extract_common_stocks(&loaded.body));
                    let index = Arc::new(StockNameIndex::build_from_map(&stocks));
                    self.cached_symbols = Some(CachedSymbols {
                        loaded,
                        stocks: Arc::clone(&stocks),
                        index: Arc::clone(&index),
                    });
                    (stocks, index)
                }
            },
            None => (Arc::new(HashMap::new()), Arc::new(StockNameIndex::build(&[]))),
        };

        self.snapshot_combined.poll(shared_dir);
        self.snapshot_krx.poll(shared_dir);
        let today_str = today.yyyymmdd();
        let snapshot = self
            .snapshot_combined
            .current()
            .filter(|loaded| loaded.header.observation_date == today_str)
            .or_else(|| {
                self.snapshot_krx
                    .current()
                    .filter(|loaded| loaded.header.observation_date == today_str)
            });
        let quotes = snapshot
            .map(|loaded| extract_quotes(&loaded.body, &common_stocks, &today_str))
            .unwrap_or_default();

        self.kiwoom_themes.poll(shared_dir);
        let mut themes = load_recommended_themes(shared_dir, recommended_override);
        if let Some(loaded) = self.kiwoom_themes.current() {
            themes.extend(loaded.body.themes.iter().map(|entry| ThemeGroup {
                source: ThemeSource::Kiwoom,
                name: entry.name.clone(),
                members: entry.members.clone(),
            }));
        }

        LoadedTickInputs { quotes, themes, stock_index }
    }
}

pub fn events_path(shared_dir: &Path, date: KstDate) -> PathBuf {
    shared_dir.join(MOVE_REASONS_FOLDER).join(format!("{}.jsonl", date.yyyymmdd()))
}

pub fn append_events(shared_dir: &Path, date: KstDate, events: &[MoveReasonEvent]) -> io::Result<()> {
    if events.is_empty() {
        return Ok(());
    }
    let path = events_path(shared_dir, date);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
    for event in events {
        let line = serde_json::to_string(event).map_err(io::Error::other)?;
        file.write_all(line.as_bytes())?;
        file.write_all(b"\n")?;
    }
    file.flush()?;
    Ok(())
}

pub fn read_events(path: &Path) -> io::Result<Vec<MoveReasonEvent>> {
    let text = std::fs::read_to_string(path)?;
    let ends_with_newline = text.ends_with('\n');
    let lines: Vec<&str> = text.lines().collect();
    let mut events = Vec::with_capacity(lines.len());
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_unterminated_last = !ends_with_newline && idx + 1 == lines.len();
        match serde_json::from_str::<MoveReasonEvent>(trimmed) {
            Ok(event) => events.push(event),
            Err(_) if is_unterminated_last => break,
            Err(error) => return Err(io::Error::new(io::ErrorKind::InvalidData, format!("{}번째 줄을 읽지 못했습니다: {error}", idx + 1))),
        }
    }
    Ok(events)
}

fn extract_common_stocks(body: &SymbolsBody) -> HashMap<String, String> {
    let mut stocks = HashMap::new();
    for row in &body.rows {
        let listing = ListingRow::from(row);
        if listing.is_spac() {
            continue;
        }
        if let Listing::Include(info) = domain::classify(&listing)
            && info.kind == SymbolKind::Common
        {
            stocks.insert(row.code.clone(), row.name.clone());
        }
    }
    stocks
}

fn extract_quotes(
    body: &SnapshotBody,
    common_stocks: &HashMap<String, String>,
    today_str: &str,
) -> HashMap<String, CommonStockQuote> {
    let mut quotes = HashMap::new();
    for row in &body.stocks {
        if row.day != today_str {
            continue;
        }
        let Some(name) = common_stocks.get(&row.code) else {
            continue;
        };
        if row.base_won == 0 || row.current_won == 0 {
            continue;
        }
        let change_pct = (row.current_won as f64 - row.base_won as f64) / row.base_won as f64 * 100.0;
        quotes.insert(
            row.code.clone(),
            CommonStockQuote {
                code: row.code.clone(),
                name: name.clone(),
                change_pct,
                traded_million_won: row.traded_million_won,
            },
        );
    }
    quotes
}

pub fn load_common_stocks(shared_dir: &Path) -> HashMap<String, String> {
    let board = Board::<SymbolsBody>::new(DataKind::Symbols);
    board.poll(shared_dir);
    board.current().map(|loaded| extract_common_stocks(&loaded.body)).unwrap_or_default()
}

pub fn load_quotes_for_day(
    shared_dir: &Path,
    common_stocks: &HashMap<String, String>,
    today: KstDate,
) -> HashMap<String, CommonStockQuote> {
    let today_str = today.yyyymmdd();
    let combined = Board::<SnapshotBody>::new(DataKind::SnapshotCombined);
    combined.poll(shared_dir);
    let loaded = combined
        .current()
        .filter(|loaded| loaded.header.observation_date == today_str)
        .or_else(|| {
            let krx = Board::<SnapshotBody>::new(DataKind::SnapshotKrx);
            krx.poll(shared_dir);
            krx.current().filter(|loaded| loaded.header.observation_date == today_str)
        });
    loaded
        .map(|loaded| extract_quotes(&loaded.body, common_stocks, &today_str))
        .unwrap_or_default()
}

pub fn load_kiwoom_themes(shared_dir: &Path) -> Vec<ThemeGroup> {
    let board = Board::<ThemesBody>::new(DataKind::KiwoomThemes);
    board.poll(shared_dir);
    let Some(loaded) = board.current() else {
        return Vec::new();
    };
    loaded
        .body
        .themes
        .iter()
        .map(|entry| ThemeGroup {
            source: ThemeSource::Kiwoom,
            name: entry.name.clone(),
            members: entry.members.clone(),
        })
        .collect()
}

pub fn load_recommended_themes(shared_dir: &Path, override_path: Option<&Path>) -> Vec<ThemeGroup> {
    let path = override_path
        .map(Path::to_path_buf)
        .unwrap_or_else(|| shared_dir.join(RECOMMENDED_THEMES_FILE));
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    if let Ok(catalog) = serde_json::from_str::<HeatmapCatalog>(&raw) {
        return catalog
            .themes
            .into_iter()
            .map(|theme| ThemeGroup {
                source: ThemeSource::Recommended,
                name: theme.name,
                members: theme.symbols.into_iter().map(String::from).collect(),
            })
            .collect();
    }
    if let Ok(themes) = serde_json::from_str::<HeatmapThemes>(&raw) {
        return themes
            .themes
            .into_iter()
            .map(|theme| ThemeGroup {
                source: ThemeSource::Recommended,
                name: theme.name,
                members: theme.symbols.into_iter().map(|s| s.0).collect(),
            })
            .collect();
    }
    tracing::warn!(path = %path.display(), "추천 테마 파일을 읽지 못했습니다");
    Vec::new()
}

#[cfg(test)]
mod tests {
    use shared_data::{Header, SnapshotRow, write_snapshot};

    use super::*;

    #[test]
    fn jsonl_append_and_read_tolerates_truncated_final_line() {
        let dir = tempfile::tempdir().unwrap();
        let day = KstDate::new(2026, 11, 23).unwrap();
        let tick = MoveReasonEvent::MinuteTick {
            at: 1_795_000_000,
            evaluated_stocks: 10,
            news_list_calls: 1,
            news_article_calls: 2,
            news_failures: 0,
            news_rate_limited: 0,
        };
        append_events(dir.path(), day, std::slice::from_ref(&tick)).unwrap();
        let path = events_path(dir.path(), day);
        let mut file = OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(b"{\"event\":\"minute_tick\",\"at\":").unwrap();

        let loaded = read_events(&path).unwrap();
        assert_eq!(loaded, vec![tick]);
    }

    #[test]
    fn common_stocks_filter_excludes_preferred_etf_reit_etn_spac_and_stale_quotes() {
        let dir = tempfile::tempdir().unwrap();
        let prev_day = KstDate::new(2026, 11, 20).unwrap();
        let day = KstDate::new(2026, 11, 23).unwrap();
        let rows = vec![
            ListingRow { code: "005930".into(), name: "삼성전자".into(), market_code: "0".into(), ..Default::default() },
            ListingRow { code: "005935".into(), name: "삼성전자우".into(), market_code: "0".into(), ..Default::default() },
            ListingRow { code: "247540".into(), name: "에코프로비엠".into(), market_code: "10".into(), ..Default::default() },
            ListingRow { code: "069500".into(), name: "KODEX 200".into(), market_code: "8".into(), ..Default::default() },
            ListingRow { code: "395400".into(), name: "SK리츠".into(), market_code: "6".into(), ..Default::default() },
            ListingRow { code: "520100".into(), name: "가상ETN".into(), market_code: "60".into(), ..Default::default() },
            ListingRow { code: "450000".into(), name: "가상제1호스팩".into(), market_code: "10".into(), company_class_name: "스팩".into(), ..Default::default() },
        ];
        let header = Header::new(DataKind::Symbols, day, 1_795_000_000, 1_795_000_000, Vec::new());
        write_snapshot(dir.path(), header, SymbolsBody::of(&rows)).unwrap();

        let common = load_common_stocks(dir.path());
        assert_eq!(common.len(), 2);
        assert_eq!(common.get("005930").map(String::as_str), Some("삼성전자"));
        assert_eq!(common.get("247540").map(String::as_str), Some("에코프로비엠"));

        let stale_header = Header::new(DataKind::SnapshotCombined, prev_day, 1_794_900_000, 1_794_900_000, Vec::new());
        write_snapshot(
            dir.path(),
            stale_header,
            SnapshotBody {
                closing: true,
                requested: 1,
                missing: 0,
                stocks: vec![SnapshotRow {
                    code: "005930".into(),
                    day: prev_day.yyyymmdd(),
                    current_won: 10500,
                    base_won: 10000,
                    open_won: 10000,
                    high_won: 10500,
                    low_won: 10000,
                    volume: 1000,
                    traded_million_won: 1200,
                    traded_at: Some(1_794_900_000),
                }],
                indices: Vec::new(),
            },
        )
        .unwrap();
        assert!(load_quotes_for_day(dir.path(), &common, day).is_empty());

        let snap_header = Header::new(DataKind::SnapshotKrx, day, 1_795_000_000, 1_795_000_000, Vec::new());
        write_snapshot(
            dir.path(),
            snap_header,
            SnapshotBody {
                closing: false,
                requested: 3,
                missing: 0,
                stocks: vec![
                    SnapshotRow { code: "005930".into(), day: day.yyyymmdd(), current_won: 10300, base_won: 10000, open_won: 10000, high_won: 10300, low_won: 10000, volume: 1000, traded_million_won: 1200, traded_at: Some(1_795_000_000) },
                    SnapshotRow { code: "005935".into(), day: day.yyyymmdd(), current_won: 10500, base_won: 10000, open_won: 10000, high_won: 10500, low_won: 10000, volume: 1000, traded_million_won: 1200, traded_at: Some(1_795_000_000) },
                ],
                indices: Vec::new(),
            },
        )
        .unwrap();
        let quotes = load_quotes_for_day(dir.path(), &common, day);
        assert_eq!(quotes.len(), 1);
        assert!((quotes["005930"].change_pct - 3.0).abs() < 1e-9);
    }

    #[test]
    fn recommended_themes_loads_both_catalog_and_heatmap_themes_formats() {
        let dir = tempfile::tempdir().unwrap();
        let catalog_path = dir.path().join("catalog.json");
        std::fs::write(
            &catalog_path,
            r#"{"version":1,"updatedAtMs":100,"themes":[{"id":"t1","name":"조선","symbols":["005930","000660"]}]}"#,
        )
        .unwrap();
        let loaded = load_recommended_themes(dir.path(), Some(&catalog_path));
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].source, ThemeSource::Recommended);
        assert_eq!(loaded[0].name, "조선");
        assert_eq!(loaded[0].members, vec!["005930", "000660"]);

        let heatmap_path = dir.path().join(RECOMMENDED_THEMES_FILE);
        std::fs::write(
            &heatmap_path,
            r#"{"revision":2,"themes":[{"id":"t2","name":"원전","symbols":["034020"]}]}"#,
        )
        .unwrap();
        let loaded_default = load_recommended_themes(dir.path(), None);
        assert_eq!(loaded_default.len(), 1);
        assert_eq!(loaded_default[0].name, "원전");
        assert_eq!(loaded_default[0].members, vec!["034020"]);
    }
}
