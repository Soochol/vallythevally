use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use domain::{Feed, IndexCode, KstDate, KstTime, Period, SeriesKey, StockCode, Venue};
use futures::FutureExt;
use futures::future::BoxFuture;

use crate::clock::kst;
use crate::collected::Collected;
use crate::collected_store::{CollectedStore, DayIndexState, StockCoverage};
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

#[derive(Debug, Default)]
pub struct CollectedDay {
    pub series: HashMap<Series, Vec<Minute>>,
    pub values: Option<DayValues>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MinuteRead {
    SeriesOnly,
    WithValues,
}

#[derive(Debug, Default)]
pub struct DayValues {
    cumulative: HashMap<StockCode, Vec<(u16, f64)>>,
    ranked: Mutex<HashMap<u16, Arc<Vec<f64>>>>,
}

pub struct ValueRank {
    pub rank: u32,
    pub ranked: u32,
}

impl DayValues {
    pub fn from_minutes(minutes: HashMap<StockCode, BTreeMap<u16, f64>>) -> DayValues {
        let cumulative = minutes
            .into_iter()
            .map(|(code, by_minute)| {
                let mut total = 0.0;
                let points = by_minute.into_iter().filter(|(m, _)| *m >= SESSION_OPEN_MINUTE).map(|(m, v)| {
                    total += v;
                    (m, total)
                });
                (code, points.collect())
            })
            .collect();
        DayValues { cumulative, ranked: Mutex::default() }
    }

    fn before(points: &[(u16, f64)], minute: u16) -> f64 {
        points.partition_point(|(m, _)| *m < minute).checked_sub(1).map_or(0.0, |k| points[k].1)
    }

    pub fn has(&self, code: StockCode) -> bool {
        self.cumulative.contains_key(&code)
    }

    pub fn rank(&self, code: StockCode, minute: u16) -> Option<ValueRank> {
        let own = Self::before(self.cumulative.get(&code)?, minute);
        if own <= 0.0 {
            return None;
        }
        let sorted = self
            .ranked
            .lock()
            .expect("거래대금 순위 잠금")
            .entry(minute)
            .or_insert_with(|| {
                let mut values: Vec<f64> = self.cumulative.values().map(|points| Self::before(points, minute)).filter(|v| *v > 0.0).collect();
                values.sort_by(|a, b| b.total_cmp(a));
                Arc::new(values)
            })
            .clone();
        Some(ValueRank { rank: sorted.partition_point(|v| *v > own) as u32 + 1, ranked: sorted.len() as u32 })
    }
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
    CollectionGap,
    Unreadable,
}

pub trait IntradayFeed: Send + Sync {
    fn collected_minutes<'a>(&'a self, day: KstDate, wanted: &'a HashSet<Series>, read: MinuteRead) -> BoxFuture<'a, Result<CollectedDay, String>>;
    fn broker_minutes(&self, series: Series, day: KstDate, from: KstDate) -> BoxFuture<'_, Result<BTreeMap<KstDate, Vec<Minute>>, String>>;
    fn program(&self, code: StockCode, day: KstDate) -> BoxFuture<'_, Result<Option<Vec<ProgramPoint>>, String>>;
    fn books<'a>(&'a self, day: KstDate, wanted: &'a [(StockCode, i64)]) -> BoxFuture<'a, Result<Vec<BookRead>, String>>;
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

#[derive(serde::Deserialize)]
struct ValueLine<'a> {
    #[serde(borrow)]
    symbol: &'a str,
    instrument: MinuteInstrument,
    venue: Option<MinuteVenue>,
    minute: u16,
    value: i64,
}

fn value_of(line: &str) -> Option<(StockCode, u16, f64)> {
    let parsed: ValueLine<'_> = serde_json::from_str(line).ok()?;
    if parsed.instrument != MinuteInstrument::Stock || parsed.venue != Some(MinuteVenue::Combined) || parsed.minute < SESSION_OPEN_MINUTE {
        return None;
    }
    Some((StockCode::parse(parsed.symbol).ok()?, parsed.minute, parsed.value as f64))
}

pub fn read_minute_day(shared: &Path, day: KstDate, wanted: &HashSet<Series>, read: MinuteRead) -> Result<CollectedDay, String> {
    let folder = shared.join(DataKind::Minute.folder()).join(day.yyyymmdd());
    let entries = match std::fs::read_dir(&folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(CollectedDay::default()),
        Err(e) => return Err(format!("분봉 폴더를 읽지 못했습니다({}): {e}", folder.display())),
    };
    let with_values = read == MinuteRead::WithValues;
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
            if with_values && line.contains(COMBINED_VENUE) && let Some((code, minute, value)) = value_of(&line) {
                file_values.insert((code, minute), value);
            }
            if !quoted_symbol(&line).is_some_and(|symbol| symbols.contains(symbol)) {
                continue;
            }
            let Ok(bar) = serde_json::from_str::<MinuteBar>(&line) else { continue };
            let Some(series) = series_of(&bar).filter(|s| wanted.contains(s)) else { continue };
            latest.entry(series).or_default().insert(bar.minute, bar);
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
        values: (!values.is_empty()).then(|| DayValues::from_minutes(values)),
    })
}

const BOOK_COLUMNS: &str = "
    b.f41, b.f61, b.f42, b.f62, b.f43, b.f63, b.f44, b.f64, b.f45, b.f65,
    b.f46, b.f66, b.f47, b.f67, b.f48, b.f68, b.f49, b.f69, b.f50, b.f70,
    b.f51, b.f71, b.f52, b.f72, b.f53, b.f73, b.f54, b.f74, b.f55, b.f75,
    b.f56, b.f76, b.f57, b.f77, b.f58, b.f78, b.f59, b.f79, b.f60, b.f80,
    b.f121, b.f125";

fn books_before_query(wanted: &[(usize, String, i64)]) -> String {
    let rows: Vec<String> = wanted.iter().map(|(k, symbol, before)| format!("({k}, '{symbol}', {before}::BIGINT)")).collect();
    let symbols: Vec<String> = wanted.iter().map(|(_, symbol, _)| format!("'{symbol}'")).collect();
    format!(
        "WITH wanted(k, symbol, before_ms) AS (VALUES {}),
        books AS (
            SELECT * FROM (
                SELECT *, row_number() OVER (PARTITION BY symbol, recv_ms ORDER BY file_row_number DESC) AS dup
                FROM read_parquet($1, file_row_number = true)
                WHERE symbol IN ({}) AND recv_ms >= $2 AND recv_ms < $3
                  AND (coalesce(f41, 0) <> 0 OR coalesce(f51, 0) <> 0)
            ) WHERE dup = 1
        )
        SELECT w.k, b.recv_ms, {BOOK_COLUMNS}
        FROM wanted w ASOF LEFT JOIN books b ON w.symbol = b.symbol AND w.before_ms > b.recv_ms",
        rows.join(", "),
        symbols.join(", ")
    )
}

fn level(row: &duckdb::Row<'_>, at: usize) -> duckdb::Result<Option<[u64; 2]>> {
    let price = row.get::<_, Option<i64>>(at)?.unwrap_or(0).unsigned_abs();
    let qty = row.get::<_, Option<i64>>(at + 1)?.unwrap_or(0).max(0).unsigned_abs();
    Ok((price > 0).then_some([price, qty]))
}

fn book_line(row: &duckdb::Row<'_>) -> duckdb::Result<Option<BookLine>> {
    let Some(recv_ms) = row.get::<_, Option<i64>>(1)? else { return Ok(None) };
    let mut asks = Vec::with_capacity(10);
    let mut bids = Vec::with_capacity(10);
    for k in 0..10 {
        asks.extend(level(row, 2 + k * 2)?);
        bids.extend(level(row, 22 + k * 2)?);
    }
    let total = |at: usize| row.get::<_, Option<i64>>(at).map(|v| v.unwrap_or(0).max(0).unsigned_abs());
    Ok(Some(BookLine { recv_ms, asks, bids, ask_total: total(42)?, bid_total: total(43)? }))
}

fn read_bucket_books(conn: &duckdb::Connection, path: &Path, day_start_ms: i64, wanted: &[(usize, String, i64)]) -> Result<HashMap<usize, BookLine>, String> {
    let path_text = crate::collected_store::path_str(path)?;
    let until = wanted.iter().map(|(_, _, before)| *before).max().unwrap_or(day_start_ms);
    let mut stmt = conn.prepare(&books_before_query(wanted)).map_err(|e| format!("호가 조회 준비 실패({path_text}): {e}"))?;
    let mut rows = stmt.query(duckdb::params![path_text, day_start_ms, until]).map_err(|e| format!("호가 조회 실패({path_text}): {e}"))?;
    let mut found = HashMap::new();
    while let Some(row) = rows.next().map_err(|e| format!("호가 행 읽기 실패({path_text}): {e}"))? {
        let k: i64 = row.get(0).map_err(|e| format!("호가 행 읽기 실패({path_text}): {e}"))?;
        if let Some(line) = book_line(row).map_err(|e| format!("호가 행 읽기 실패({path_text}): {e}"))? {
            found.insert(k as usize, line);
        }
    }
    Ok(found)
}

fn interrupted(coverage: &StockCoverage, day_start_ms: i64, since_ms: i64, before_ms: i64) -> bool {
    before_ms > day_start_ms + i64::from(coverage.end_minute_exclusive) * 60_000 || coverage.gaps.iter().any(|&(from, to)| from < before_ms && to > since_ms)
}

struct BookAsk {
    slot: usize,
    symbol: String,
    before_ms: i64,
    coverage: StockCoverage,
}

pub struct BookPlan {
    day: KstDate,
    day_start_ms: i64,
    reads: Vec<BookRead>,
    by_file: BTreeMap<PathBuf, Vec<BookAsk>>,
}

impl BookPlan {
    pub fn needs_query(&self) -> bool {
        !self.by_file.is_empty()
    }

    fn unseen(&self, ask: &BookAsk) -> BookRead {
        if interrupted(&ask.coverage, self.day_start_ms, self.day_start_ms, ask.before_ms) { BookRead::CollectionGap } else { BookRead::NoLineBefore }
    }

    pub fn read(mut self, store: &CollectedStore) -> Vec<BookRead> {
        if !self.needs_query() {
            return self.reads;
        }
        let conn = match store.connect() {
            Ok(conn) => conn,
            Err(reason) => {
                tracing::warn!(%reason, day = %self.day, "호가 조회 연결을 열지 못해 진입 호가를 비웁니다");
                for ask in self.by_file.values().flatten() {
                    self.reads[ask.slot] = BookRead::Unreadable;
                }
                return self.reads;
            }
        };
        for (path, group) in std::mem::take(&mut self.by_file) {
            let wanted: Vec<(usize, String, i64)> = group.iter().map(|ask| (ask.slot, ask.symbol.clone(), ask.before_ms)).collect();
            match read_bucket_books(&conn, &path, self.day_start_ms, &wanted) {
                Ok(mut found) => {
                    for ask in &group {
                        self.reads[ask.slot] = match found.remove(&ask.slot) {
                            Some(line) if interrupted(&ask.coverage, self.day_start_ms, line.recv_ms, ask.before_ms) => BookRead::CollectionGap,
                            Some(line) => BookRead::Found(line),
                            None => self.unseen(ask),
                        };
                    }
                }
                Err(reason) => {
                    tracing::warn!(%reason, day = %self.day, "진입 호가를 읽지 못했습니다");
                    for ask in &group {
                        self.reads[ask.slot] = BookRead::Unreadable;
                    }
                }
            }
        }
        self.reads
    }
}

pub fn plan_books(store: &CollectedStore, hoga: &Path, day: KstDate, wanted: &[(StockCode, i64)]) -> BookPlan {
    let date = day.yyyymmdd();
    let day_start_ms = kst(day, 0, 0, 0).unix() * 1000;
    let mut plan = BookPlan { day, day_start_ms, reads: vec![BookRead::SymbolNotCollected; wanted.len()], by_file: BTreeMap::new() };
    if wanted.is_empty() {
        return plan;
    }
    let index = match store.load_day_index(hoga, &date) {
        Ok((_, DayIndexState::Ready(index))) => index,
        Ok(_) => {
            plan.reads = vec![BookRead::DayNotCollected; wanted.len()];
            return plan;
        }
        Err(reason) => {
            tracing::warn!(%reason, %day, "수집 저장소의 날짜 목록을 읽지 못해 진입 호가를 비웁니다");
            plan.reads = vec![BookRead::Unreadable; wanted.len()];
            return plan;
        }
    };
    let book_dir = crate::collected_store::warm::day_dir(hoga, &date).join("0D");
    let mut files: HashMap<String, Result<bool, String>> = HashMap::new();
    for (slot, &(code, before_ms)) in wanted.iter().enumerate() {
        let Some(coverage) = index.stocks.get(code.as_str()) else { continue };
        let symbol = format!("{}_AL", code.as_str());
        let file = crate::collected_store::bucket_file_name(&symbol, index.buckets);
        let ask = BookAsk { slot, symbol, before_ms, coverage: coverage.clone() };
        match files.entry(file.clone()).or_insert_with(|| crate::collected_store::file_exists(&book_dir.join(&file))) {
            Ok(true) => plan.by_file.entry(book_dir.join(file)).or_default().push(ask),
            Ok(false) => plan.reads[slot] = plan.unseen(&ask),
            Err(reason) => {
                tracing::warn!(%reason, %day, "진입 호가 파일을 확인하지 못했습니다");
                plan.reads[slot] = BookRead::Unreadable;
            }
        }
    }
    plan
}

pub struct LiveIntradayFeed {
    pub paths: CollectorPaths,
    pub source: Arc<dyn MarketSource>,
    pub collected: Arc<Collected>,
    pub now: KstTime,
}

impl IntradayFeed for LiveIntradayFeed {
    fn collected_minutes<'a>(&'a self, day: KstDate, wanted: &'a HashSet<Series>, read: MinuteRead) -> BoxFuture<'a, Result<CollectedDay, String>> {
        let shared = self.paths.shared_dir().map(Path::to_path_buf);
        let wanted = wanted.clone();
        async move {
            let Some(shared) = shared else { return Ok(CollectedDay::default()) };
            tokio::task::spawn_blocking(move || read_minute_day(&shared, day, &wanted, read)).await.map_err(|e| format!("분봉 읽기 작업이 멈췄습니다: {e}"))?
        }
        .boxed()
    }

    fn books<'a>(&'a self, day: KstDate, wanted: &'a [(StockCode, i64)]) -> BoxFuture<'a, Result<Vec<BookRead>, String>> {
        let hoga = self.paths.hoga_dir().map(Path::to_path_buf);
        let store = self.collected.store().clone();
        let wanted = wanted.to_vec();
        async move {
            let Some(hoga) = hoga else { return Ok(vec![BookRead::DayNotCollected; wanted.len()]) };
            if wanted.is_empty() {
                return Ok(Vec::new());
            }
            let planner = store.clone();
            let plan = tokio::task::spawn_blocking(move || plan_books(&planner, &hoga, day, &wanted)).await.map_err(|e| format!("호가 읽기 준비가 멈췄습니다: {e}"))?;
            if !plan.needs_query() {
                return Ok(plan.read(&store));
            }
            let permit = store.acquire_permit().await.map_err(|e| format!("호가 조회 허가를 얻지 못했습니다: {e}"))?;
            tokio::task::spawn_blocking(move || {
                let reads = plan.read(&store);
                drop(permit);
                reads
            })
            .await
            .map_err(|e| format!("호가 읽기 작업이 멈췄습니다: {e}"))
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
