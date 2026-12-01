use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::Arc;

use domain::{Feed, IndexCode, KstDate, KstTime, Period, SeriesKey, StockCode, Venue};
use futures::FutureExt;
use futures::future::BoxFuture;

use crate::clock::kst;
use crate::collected::Collected;
use crate::collected_store::{CollectedStore, DayIndexState};
use crate::market_source::{MarketSource, MergeScope, Priority};
use crate::shared_data::{CollectorPaths, DataKind, MinuteBar, MinuteInstrument, MinuteVenue};

pub const SESSION_OPEN_MINUTE: u16 = 540;
const LAST_WINDOW_SECS: u32 = 600;
const PREVIOUS_WINDOW_SECS: u32 = 1800;
const BROKER_PAGES_PER_SERIES: usize = 4;
const MILLION: f64 = 1_000_000.0;
const COMBINED_VENUE: &str = "\"venue\":\"combined\"";

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Minute {
    pub minute: u16,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub value: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProgramPoint {
    pub secs: u32,
    pub net_won: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Series {
    Stock(StockCode),
    Index(IndexCode),
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct CollectedDay {
    pub series: HashMap<Series, Vec<Minute>>,
    pub values: Option<HashMap<StockCode, Vec<(u16, f64)>>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookLine {
    pub recv_ms: i64,
    pub asks: Vec<[u64; 2]>,
    pub bids: Vec<[u64; 2]>,
    pub ask_total: u64,
    pub bid_total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BookRead {
    Found(BookLine),
    NoLineBefore,
    SymbolNotCollected,
    DayNotCollected,
}

pub trait IntradayFeed: Send + Sync {
    fn collected_minutes<'a>(&'a self, day: KstDate, wanted: &'a HashSet<Series>, with_values: bool) -> BoxFuture<'a, Result<CollectedDay, String>>;
    fn broker_minutes(&self, series: Series, day: KstDate, from: KstDate) -> BoxFuture<'_, Result<BTreeMap<KstDate, Vec<Minute>>, String>>;
    fn program(&self, code: StockCode, day: KstDate) -> BoxFuture<'_, Result<Option<Vec<ProgramPoint>>, String>>;
    fn books<'a>(&'a self, day: KstDate, wanted: &'a [(StockCode, i64)]) -> BoxFuture<'a, Result<Vec<BookRead>, String>>;
}

pub struct ValueRank {
    pub rank: u32,
    pub ranked: u32,
}

pub fn value_rank(values: &HashMap<StockCode, Vec<(u16, f64)>>, code: StockCode, entry_minute: u16) -> Option<ValueRank> {
    let traded = |minutes: &[(u16, f64)]| minutes.iter().filter(|(m, _)| *m >= SESSION_OPEN_MINUTE && *m < entry_minute).map(|(_, v)| v).sum::<f64>();
    let own = traded(values.get(&code)?);
    let mut ranked = 0u32;
    let mut ahead = 0u32;
    for minutes in values.values() {
        let value = traded(minutes);
        if value > 0.0 {
            ranked += 1;
            if value > own {
                ahead += 1;
            }
        }
    }
    (own > 0.0).then_some(ValueRank { rank: ahead + 1, ranked })
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ToEntry {
    pub high: f64,
    pub low: f64,
    pub vwap: Option<f64>,
    pub value: f64,
    pub volume: f64,
}

pub fn entry_minute(secs: u32) -> u16 {
    (secs / 60) as u16
}

fn session_before(minutes: &[Minute], entry_minute: u16) -> impl Iterator<Item = &Minute> {
    minutes.iter().filter(move |m| m.minute >= SESSION_OPEN_MINUTE && m.minute < entry_minute)
}

pub fn up_to_entry(minutes: &[Minute], entry_minute: u16, price: f64) -> ToEntry {
    let mut out = ToEntry { high: price, low: price, vwap: None, value: 0.0, volume: 0.0 };
    for m in session_before(minutes, entry_minute) {
        out.high = out.high.max(m.high);
        out.low = out.low.min(m.low);
        out.value += m.value;
        out.volume += m.volume;
    }
    out.vwap = (out.volume > 0.0).then(|| out.value / out.volume);
    out
}

pub fn volume_before(minutes: &[Minute], entry_minute: u16) -> f64 {
    session_before(minutes, entry_minute).map(|m| m.volume).sum()
}

pub fn index_change_pct(minutes: &[Minute], entry_minute: u16, prev_close: f64) -> Option<f64> {
    let last = session_before(minutes, entry_minute).last()?;
    (prev_close > 0.0).then(|| (last.close / prev_close - 1.0) * 100.0)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProgramAtEntry {
    pub to_entry: f64,
    pub last_window: f64,
    pub previous_window: f64,
    pub day: Option<f64>,
}

fn cumulative_at(points: &[ProgramPoint], secs: u32) -> f64 {
    let at = points.partition_point(|p| p.secs < secs);
    at.checked_sub(1).map_or(0.0, |k| points[k].net_won)
}

pub fn program_at(points: &[ProgramPoint], entry_secs: u32) -> ProgramAtEntry {
    let to_entry = cumulative_at(points, entry_secs);
    let window_start = entry_secs.saturating_sub(LAST_WINDOW_SECS);
    let before_window = cumulative_at(points, window_start);
    ProgramAtEntry {
        to_entry,
        last_window: to_entry - before_window,
        previous_window: before_window - cumulative_at(points, window_start.saturating_sub(PREVIOUS_WINDOW_SECS)),
        day: points.last().map(|p| p.net_won),
    }
}

fn series_of(bar: &MinuteBar) -> Option<Series> {
    match bar.instrument {
        MinuteInstrument::Index => IndexCode::parse(&bar.symbol).ok().map(Series::Index),
        MinuteInstrument::Stock if bar.venue == Some(MinuteVenue::Combined) => StockCode::parse(&bar.symbol).ok().map(Series::Stock),
        MinuteInstrument::Stock => None,
    }
}

fn quoted_symbol(line: &str) -> Option<&str> {
    const KEY: &str = "\"symbol\":\"";
    let start = line.find(KEY)? + KEY.len();
    let len = line[start..].find('"')?;
    Some(&line[start..start + len])
}

pub fn read_minute_day(shared: &Path, day: KstDate, wanted: &HashSet<Series>, with_values: bool) -> Result<CollectedDay, String> {
    let folder = shared.join(DataKind::Minute.folder()).join(day.yyyymmdd());
    let entries = match std::fs::read_dir(&folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(CollectedDay::default()),
        Err(e) => return Err(format!("분봉 폴더를 읽지 못했습니다({}): {e}", folder.display())),
    };
    let symbols: HashSet<String> = wanted
        .iter()
        .map(|s| match s {
            Series::Stock(code) => code.as_str().to_owned(),
            Series::Index(code) => code.as_str().to_owned(),
        })
        .collect();
    let mut merged: HashMap<Series, BTreeMap<u16, MinuteBar>> = HashMap::new();
    let mut values: HashMap<StockCode, BTreeMap<u16, f64>> = HashMap::new();
    let mut names: Vec<_> = entries.filter_map(Result::ok).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == crate::shared_data::FEED_EXTENSION)).collect();
    names.sort();
    for path in names {
        let file = std::fs::File::open(&path).map_err(|e| format!("분봉 파일을 열지 못했습니다({}): {e}", path.display()))?;
        let mut latest: HashMap<Series, BTreeMap<u16, MinuteBar>> = HashMap::new();
        let mut file_values: HashMap<(StockCode, u16), f64> = HashMap::new();
        for line in BufReader::new(file).lines() {
            let line = line.map_err(|e| format!("분봉 파일을 읽지 못했습니다({}): {e}", path.display()))?;
            let symbol_wanted = quoted_symbol(&line).is_some_and(|symbol| symbols.contains(symbol));
            if !(symbol_wanted || (with_values && line.contains(COMBINED_VENUE))) {
                continue;
            }
            let Ok(bar) = serde_json::from_str::<MinuteBar>(&line) else { continue };
            let Some(series) = series_of(&bar) else { continue };
            if let (true, Series::Stock(code)) = (with_values, series) {
                file_values.insert((code, bar.minute), bar.value as f64);
            }
            if wanted.contains(&series) {
                latest.entry(series).or_default().insert(bar.minute, bar);
            }
        }
        for ((code, minute), value) in file_values {
            *values.entry(code).or_default().entry(minute).or_default() += value;
        }
        for (series, bars) in latest {
            let into = merged.entry(series).or_default();
            for (minute, bar) in bars {
                match into.get_mut(&minute) {
                    Some(earlier) => {
                        if let Some(both) = earlier.merged_with(&bar) {
                            *earlier = both;
                        }
                    }
                    None => {
                        into.insert(minute, bar);
                    }
                }
            }
        }
    }
    Ok(CollectedDay {
        series: merged
            .into_iter()
            .map(|(series, bars)| (series, bars.into_values().map(|b| Minute { minute: b.minute, high: b.high, low: b.low, close: b.close, volume: b.volume as f64, value: b.value as f64 }).collect()))
            .collect(),
        values: with_values.then(|| values.into_iter().map(|(code, minutes)| (code, minutes.into_iter().collect())).collect()),
    })
}

const BOOK_BEFORE_QUERY: &str = "
SELECT recv_ms,
    f41, f61, f42, f62, f43, f63, f44, f64, f45, f65,
    f46, f66, f47, f67, f48, f68, f49, f69, f50, f70,
    f51, f71, f52, f72, f53, f73, f54, f74, f55, f75,
    f56, f76, f57, f77, f58, f78, f59, f79, f60, f80,
    f121, f125
FROM read_parquet($1, file_row_number = true)
WHERE symbol = $2 AND recv_ms >= $3 AND recv_ms < $4
ORDER BY recv_ms DESC, file_row_number DESC
LIMIT 1
";

fn level(row: &duckdb::Row<'_>, at: usize) -> duckdb::Result<Option<[u64; 2]>> {
    let price = row.get::<_, Option<i64>>(at)?.unwrap_or(0).unsigned_abs();
    let qty = row.get::<_, Option<i64>>(at + 1)?.unwrap_or(0).max(0).unsigned_abs();
    Ok((price > 0).then_some([price, qty]))
}

fn read_book_before(conn: &duckdb::Connection, path: &Path, code: StockCode, day_start_ms: i64, before_ms: i64) -> Result<Option<BookLine>, String> {
    let path_text = crate::collected_store::path_str(path)?;
    let symbol = format!("{}_AL", code.as_str());
    let mut stmt = conn.prepare(BOOK_BEFORE_QUERY).map_err(|e| format!("호가 조회 준비 실패({path_text}): {e}"))?;
    let mut rows = stmt.query(duckdb::params![path_text, symbol, day_start_ms, before_ms]).map_err(|e| format!("호가 조회 실패({path_text}): {e}"))?;
    let Some(row) = rows.next().map_err(|e| format!("호가 행 읽기 실패({path_text}): {e}"))? else { return Ok(None) };
    let read = || -> duckdb::Result<BookLine> {
        let mut asks = Vec::with_capacity(10);
        let mut bids = Vec::with_capacity(10);
        for k in 0..10 {
            asks.extend(level(row, 1 + k * 2)?);
            bids.extend(level(row, 21 + k * 2)?);
        }
        let total = |at: usize| row.get::<_, Option<i64>>(at).map(|v| v.unwrap_or(0).max(0).unsigned_abs());
        Ok(BookLine { recv_ms: row.get(0)?, asks, bids, ask_total: total(41)?, bid_total: total(42)? })
    };
    read().map(Some).map_err(|e| format!("호가 행 읽기 실패({path_text}): {e}"))
}

pub fn read_books(store: &CollectedStore, hoga: &Path, day: KstDate, wanted: &[(StockCode, i64)]) -> Result<Vec<BookRead>, String> {
    let date = day.yyyymmdd();
    let (_, state) = store.load_day_index(hoga, &date)?;
    let DayIndexState::Ready(index) = state else {
        return Ok(vec![BookRead::DayNotCollected; wanted.len()]);
    };
    let day_dir = hoga.join("store").join(&date);
    let day_start_ms = kst(day, 0, 0, 0).unix() * 1000;
    let conn = crate::collected_store::open_connection()?;
    wanted
        .iter()
        .map(|&(code, before_ms)| {
            if !index.stocks.contains_key(code.as_str()) {
                return Ok(BookRead::SymbolNotCollected);
            }
            let path = day_dir.join("0D").join(crate::collected_store::bucket_file_name(&format!("{}_AL", code.as_str()), index.buckets));
            if !crate::collected_store::file_exists(&path)? {
                return Ok(BookRead::SymbolNotCollected);
            }
            Ok(read_book_before(&conn, &path, code, day_start_ms, before_ms)?.map_or(BookRead::NoLineBefore, BookRead::Found))
        })
        .collect()
}

pub struct LiveIntradayFeed {
    pub paths: CollectorPaths,
    pub source: Arc<dyn MarketSource>,
    pub collected: Arc<Collected>,
    pub now: KstTime,
}

impl IntradayFeed for LiveIntradayFeed {
    fn collected_minutes<'a>(&'a self, day: KstDate, wanted: &'a HashSet<Series>, with_values: bool) -> BoxFuture<'a, Result<CollectedDay, String>> {
        let shared = self.paths.shared_dir().map(Path::to_path_buf);
        let wanted = wanted.clone();
        async move {
            let Some(shared) = shared else { return Ok(CollectedDay::default()) };
            tokio::task::spawn_blocking(move || read_minute_day(&shared, day, &wanted, with_values)).await.map_err(|e| format!("분봉 읽기 작업이 멈췄습니다: {e}"))?
        }
        .boxed()
    }

    fn books<'a>(&'a self, day: KstDate, wanted: &'a [(StockCode, i64)]) -> BoxFuture<'a, Result<Vec<BookRead>, String>> {
        let hoga = self.paths.hoga_dir().map(Path::to_path_buf);
        let store = self.collected.store().clone();
        let wanted = wanted.to_vec();
        async move {
            let Some(hoga) = hoga else { return Ok(vec![BookRead::DayNotCollected; wanted.len()]) };
            tokio::task::spawn_blocking(move || read_books(&store, &hoga, day, &wanted)).await.map_err(|e| format!("호가 읽기 작업이 멈췄습니다: {e}"))?
        }
        .boxed()
    }

    fn broker_minutes(&self, series: Series, day: KstDate, from: KstDate) -> BoxFuture<'_, Result<BTreeMap<KstDate, Vec<Minute>>, String>> {
        async move {
            let feed = match series {
                Series::Stock(code) => Feed::Stock(code, Venue::Combined),
                Series::Index(code) => Feed::Index(code),
            };
            let key = SeriesKey { feed, period: Period::M1 };
            let mut days: BTreeMap<KstDate, Vec<Minute>> = BTreeMap::new();
            let mut cursor = None;
            for _ in 0..BROKER_PAGES_PER_SERIES {
                let page = self.source.chart_page(key, day, cursor, Priority::Background, MergeScope::Shared).await.map_err(|e| format!("증권사 분봉을 받지 못했습니다: {e}"))?;
                let oldest = page.bars.first().map(|b| b.bucket.start().kst_date());
                for bar in &page.bars {
                    let start = bar.bucket.start();
                    let date = start.kst_date();
                    if date < from || date > day {
                        continue;
                    }
                    let (close, volume) = (bar.ohlcv.close().to_f64(), bar.ohlcv.volume().0 as f64);
                    days.entry(date).or_default().push(Minute {
                        minute: entry_minute(start.kst_time_of_day().secs()),
                        high: bar.ohlcv.high().to_f64(),
                        low: bar.ohlcv.low().to_f64(),
                        close,
                        volume,
                        value: close * volume,
                    });
                }
                cursor = page.next;
                if cursor.is_none() || oldest.is_none_or(|d| d < from) {
                    break;
                }
            }
            for minutes in days.values_mut() {
                minutes.sort_by_key(|m| m.minute);
                minutes.dedup_by_key(|m| m.minute);
            }
            Ok(days)
        }
        .boxed()
    }

    fn program(&self, code: StockCode, day: KstDate) -> BoxFuture<'_, Result<Option<Vec<ProgramPoint>>, String>> {
        async move {
            let slice = self.collected.program_day(self.paths.clone(), code, day, &day.yyyymmdd(), None, self.now).await?;
            if slice.snapshots.is_empty() {
                return Ok(None);
            }
            let mut points: Vec<ProgramPoint> = slice.snapshots.iter().map(|row| ProgramPoint { secs: row.hhmmss.secs(), net_won: row.net_buy_amount_million_won as f64 * MILLION }).collect();
            points.sort_by_key(|p| p.secs);
            Ok(Some(points))
        }
        .boxed()
    }
}
