use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::UNIX_EPOCH;

use domain::{KstDate, StockCode};

use crate::clock::Clock;
use super::format::{DataKind, FEED_EXTENSION, FORMAT_VERSION, Header, file_identity};
use super::minute_closed::{ClosedMinutePeriod, KRX_REGULAR_CLOSE_MINUTE, KRX_REGULAR_OPEN_MINUTE, is_krx_regular_minute};
use super::quote_cell::{
    CurrentQuoteCellEntry, QUOTE_CELL_CURRENT_FILE, QuoteCell, QuoteCellFeedLine, SCREENER_QUOTE_MAX_MINUTE,
    aggregate_quote_cells, fold_quote_cell, merge_minute_quote_cell, read_live_quote_cell_current_envelope,
};

pub const SILENT_KEY_STALE_SECS: i64 = 180;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KrxStockQuoteCells {
    finished: Arc<[Vec<(u16, QuoteCell)>; 7]>,
    current_overrides: [Vec<(u16, QuoteCell)>; 7],
}

fn aggregate_finished(merged_finished: &BTreeMap<u16, (u32, QuoteCell)>) -> [Vec<(u16, QuoteCell)>; 7] {
    let finished_valid: BTreeMap<u16, QuoteCell> = merged_finished
        .iter()
        .filter_map(|(&minute, &(_, cell))| {
            if !is_krx_regular_minute(minute) {
                return None;
            }
            let finalized = cell.finalize_merged();
            (!finalized.is_empty()).then_some((minute, finalized))
        })
        .collect();
    std::array::from_fn(|idx| aggregate_quote_cells(ClosedMinutePeriod::ALL[idx], &finished_valid))
}

impl KrxStockQuoteCells {
    pub fn of_finished(minutes: &BTreeMap<u16, QuoteCell>) -> Option<KrxStockQuoteCells> {
        let regular: BTreeMap<u16, QuoteCell> = minutes
            .iter()
            .filter_map(|(&minute, &cell)| {
                let normalized = cell.normalized();
                (is_krx_regular_minute(minute) && !normalized.is_empty()).then_some((minute, normalized))
            })
            .collect();
        if regular.is_empty() {
            return None;
        }
        let finished = Arc::new(std::array::from_fn(|idx| aggregate_quote_cells(ClosedMinutePeriod::ALL[idx], &regular)));
        if finished.iter().all(Vec::is_empty) {
            return None;
        }
        let current_overrides = std::array::from_fn(|_| Vec::new());
        Some(KrxStockQuoteCells { finished, current_overrides })
    }

    fn build_with_cached(
        cached: Option<&CachedFinishedStock>,
        current_entries: &[CurrentQuoteCellEntry],
    ) -> Option<KrxStockQuoteCells> {
        let mut current_by_minute: BTreeMap<u16, (u32, QuoteCell)> = BTreeMap::new();
        for entry in current_entries {
            if !is_krx_regular_minute(entry.m) {
                continue;
            }
            let incoming = (entry.c, entry.cell());
            current_by_minute
                .entry(entry.m)
                .and_modify(|existing| *existing = merge_minute_quote_cell(*existing, incoming))
                .or_insert(incoming);
        }

        if current_by_minute.is_empty() {
            let cached = cached?;
            if cached.finished.iter().all(Vec::is_empty) {
                return None;
            }
            return Some(KrxStockQuoteCells {
                finished: Arc::clone(&cached.finished),
                current_overrides: std::array::from_fn(|_| Vec::new()),
            });
        }

        for (&minute, entry) in &mut current_by_minute {
            if let Some(finished_entry) = cached.and_then(|c| c.merged.get(&minute)) {
                *entry = merge_minute_quote_cell(*finished_entry, *entry);
            }
        }

        let current_overrides: [Vec<(u16, QuoteCell)>; 7] = std::array::from_fn(|idx| {
            let step = ClosedMinutePeriod::ALL[idx].minutes();
            let mut buckets: Vec<u16> = current_by_minute.keys().map(|&m| m - (m % step)).collect();
            buckets.dedup();
            buckets
                .into_iter()
                .map(|bucket| {
                    let end = bucket.saturating_add(step);
                    let mut acc = QuoteCell::EMPTY;
                    let mut finished_iter = cached.map(|c| c.merged.range(bucket..end)).into_iter().flatten().peekable();
                    let mut current_iter = current_by_minute.range(bucket..end).peekable();
                    loop {
                        let next_entry = match (finished_iter.peek(), current_iter.peek()) {
                            (Some(&(&fm, &fc)), Some(&(&cm, &cc))) => {
                                if cm < fm {
                                    current_iter.next();
                                    (cm, cc)
                                } else if cm == fm {
                                    finished_iter.next();
                                    current_iter.next();
                                    (cm, cc)
                                } else {
                                    finished_iter.next();
                                    (fm, fc)
                                }
                            }
                            (Some(&(&fm, &fc)), None) => {
                                finished_iter.next();
                                (fm, fc)
                            }
                            (None, Some(&(&cm, &cc))) => {
                                current_iter.next();
                                (cm, cc)
                            }
                            (None, None) => break,
                        };
                        if !is_krx_regular_minute(next_entry.0) {
                            continue;
                        }
                        let finalized = next_entry.1.1.finalize_merged();
                        if !finalized.is_empty() {
                            acc = fold_quote_cell(acc, finalized);
                        }
                    }
                    (bucket, acc)
                })
                .collect()
        });

        let finished = cached.map_or_else(
            || Arc::new(std::array::from_fn(|_| Vec::new())),
            |c| Arc::clone(&c.finished),
        );
        if finished.iter().all(Vec::is_empty) && current_overrides.iter().all(|v| v.iter().all(|(_, c)| c.is_empty())) {
            return None;
        }
        Some(KrxStockQuoteCells { finished, current_overrides })
    }

    pub fn cell_at(&self, period_index: usize, minute: u16, include_current: bool) -> QuoteCell {
        if include_current {
            for &(bucket, cell) in &self.current_overrides[period_index] {
                if bucket == minute {
                    return cell;
                }
            }
        }
        let slice = &self.finished[period_index];
        match slice.binary_search_by_key(&minute, |&(m, _)| m) {
            Ok(pos) => slice[pos].1,
            Err(_) => QuoteCell::EMPTY,
        }
    }
}

const STOCK_SHARDS: usize = 256;

type StockShard = Arc<HashMap<StockCode, Arc<KrxStockQuoteCells>>>;

#[derive(Debug, Clone)]
pub struct QuoteCellStocks {
    shards: Arc<[StockShard; STOCK_SHARDS]>,
}

impl Default for QuoteCellStocks {
    fn default() -> Self {
        Self {
            shards: Arc::new(std::array::from_fn(|_| Arc::new(HashMap::new()))),
        }
    }
}

impl QuoteCellStocks {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, code: &StockCode) -> Option<&Arc<KrxStockQuoteCells>> {
        self.shards[stock_shard(code)].get(code)
    }

    fn from_entries(entries: impl IntoIterator<Item = (StockCode, Arc<KrxStockQuoteCells>)>) -> Self {
        let mut shards: [HashMap<StockCode, Arc<KrxStockQuoteCells>>; STOCK_SHARDS] = std::array::from_fn(|_| HashMap::new());
        for (code, cells) in entries {
            shards[stock_shard(&code)].insert(code, cells);
        }
        Self {
            shards: Arc::new(shards.map(Arc::new)),
        }
    }

    fn apply(&mut self, updates: Vec<(StockCode, Option<Arc<KrxStockQuoteCells>>)>) -> usize {
        if updates.is_empty() {
            return 0;
        }
        let outer = Arc::make_mut(&mut self.shards);
        let mut cloned_entries = 0usize;
        let mut touched = [false; STOCK_SHARDS];
        for (code, built) in updates {
            let idx = stock_shard(&code);
            if !touched[idx] {
                touched[idx] = true;
                if Arc::strong_count(&outer[idx]) > 1 {
                    cloned_entries += outer[idx].len();
                }
            }
            let shard = Arc::make_mut(&mut outer[idx]);
            match built {
                Some(cells) => {
                    shard.insert(code, cells);
                }
                None => {
                    shard.remove(&code);
                }
            }
        }
        cloned_entries
    }
}

fn stock_shard(code: &StockCode) -> usize {
    let mut hash: u32 = 2_166_136_261;
    for &byte in code.as_str().as_bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(16_777_619);
    }
    (hash as usize) & (STOCK_SHARDS - 1)
}

#[derive(Debug, Clone, Default)]
pub struct KrxQuoteCellSnapshot {
    pub day: Option<KstDate>,
    pub generation: u64,
    pub finished_generation: u64,
    pub watermark_minute: Option<u16>,
    pub latest_sec: Option<u32>,
    pub stocks: QuoteCellStocks,
}

impl KrxQuoteCellSnapshot {
    pub fn cell_at(&self, code: &StockCode, period_index: usize, minute: u16, include_current: bool) -> QuoteCell {
        self.stocks.get(code).map_or(QuoteCell::EMPTY, |stock| stock.cell_at(period_index, minute, include_current))
    }
}

struct Tail {
    identity: u64,
    offset: u64,
    head: Vec<u8>,
    rejected: bool,
}

impl Tail {
    fn fresh() -> Tail {
        Tail { identity: 0, offset: 0, head: Vec::new(), rejected: false }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    identity: u64,
    len: u64,
    modified_nanos: u128,
}

impl FileStamp {
    fn of(path: &Path) -> Option<FileStamp> {
        let meta = fs::metadata(path).ok()?;
        let modified_nanos = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos());
        Some(FileStamp { identity: file_identity(&meta), len: meta.len(), modified_nanos })
    }
}

#[derive(Default)]
struct KeyQuoteCells {
    tail: Option<Tail>,
    finished: HashMap<StockCode, BTreeMap<u16, (u32, QuoteCell)>>,
    max_finished_minute: Option<u16>,
    max_finished_sec: Option<u32>,
    sealed_minute: Option<u16>,
    current_stamp: Option<FileStamp>,
    current_written_at: Option<i64>,
    current: HashMap<StockCode, CurrentQuoteCellEntry>,
    max_current_sec: Option<u32>,
}

impl KeyQuoteCells {
    fn recompute_finished_bounds(&mut self) {
        self.max_finished_minute = None;
        self.max_finished_sec = None;
        for minutes in self.finished.values() {
            if let Some((&last_min, _)) = minutes.iter().next_back() {
                self.max_finished_minute = Some(self.max_finished_minute.map_or(last_min, |prev| prev.max(last_min)));
            }
            for &(close_sec, _) in minutes.values() {
                self.max_finished_sec = Some(self.max_finished_sec.map_or(close_sec, |prev| prev.max(close_sec)));
            }
        }
    }
}

struct CachedFinishedStock {
    merged: BTreeMap<u16, (u32, QuoteCell)>,
    finished: Arc<[Vec<(u16, QuoteCell)>; 7]>,
}

#[derive(Default)]
struct Reading {
    day: Option<KstDate>,
    keys: BTreeMap<String, KeyQuoteCells>,
    cached_finished: HashMap<StockCode, CachedFinishedStock>,
}

#[derive(Default)]
struct Published {
    day: Option<KstDate>,
    generation: u64,
    finished_generation: u64,
    watermark_minute: Option<u16>,
    latest_sec: Option<u32>,
    stocks: QuoteCellStocks,
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct PollStats {
    pub rebuilt_stocks: usize,
    pub finished_rebuilds: usize,
    pub cloned_map_entries: usize,
}

pub struct QuoteCellBook {
    clock: Clock,
    reading: Mutex<Reading>,
    published: RwLock<Published>,
    errors: AtomicU64,
    #[cfg(test)]
    last_stats: Mutex<PollStats>,
}

impl Default for QuoteCellBook {
    fn default() -> Self {
        QuoteCellBook::new()
    }
}

impl QuoteCellBook {
    pub fn new() -> QuoteCellBook {
        QuoteCellBook::with_clock(Clock::system())
    }

    pub fn with_clock(clock: Clock) -> QuoteCellBook {
        QuoteCellBook {
            clock,
            reading: Mutex::new(Reading::default()),
            published: RwLock::new(Published::default()),
            errors: AtomicU64::new(0),
            #[cfg(test)]
            last_stats: Mutex::new(PollStats::default()),
        }
    }

    #[cfg(test)]
    pub(super) fn last_poll_stats(&self) -> PollStats {
        *self.last_stats.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn errors(&self) -> u64 {
        self.errors.load(Ordering::Relaxed)
    }

    pub fn day(&self) -> Option<KstDate> {
        self.published.read().unwrap_or_else(|e| e.into_inner()).day
    }

    pub fn snapshot(&self) -> KrxQuoteCellSnapshot {
        let published = self.published.read().unwrap_or_else(|e| e.into_inner());
        KrxQuoteCellSnapshot {
            day: published.day,
            generation: published.generation,
            finished_generation: published.finished_generation,
            watermark_minute: published.watermark_minute,
            latest_sec: published.latest_sec,
            stocks: published.stocks.clone(),
        }
    }

    pub fn publish_cells(
        &self,
        day: KstDate,
        watermark_minute: Option<u16>,
        stocks: impl IntoIterator<Item = (StockCode, BTreeMap<u16, QuoteCell>)>,
    ) {
        self.publish_cells_with_current(day, watermark_minute, stocks, std::iter::empty());
    }

    pub fn publish_cells_with_current(
        &self,
        day: KstDate,
        watermark_minute: Option<u16>,
        stocks: impl IntoIterator<Item = (StockCode, BTreeMap<u16, QuoteCell>)>,
        current: impl IntoIterator<Item = (StockCode, CurrentQuoteCellEntry)>,
    ) {
        let mut by_stock: HashMap<StockCode, BTreeMap<u16, (u32, QuoteCell)>> = HashMap::new();
        for (code, minutes) in stocks {
            let entry = by_stock.entry(code).or_default();
            for (minute, cell) in minutes {
                if is_krx_regular_minute(minute) {
                    entry.insert(minute, (u32::from(minute) * 60 + 59, cell.normalized()));
                }
            }
        }
        let mut current_map: HashMap<StockCode, Vec<CurrentQuoteCellEntry>> = HashMap::new();
        let mut latest_sec = watermark_minute.map(|wm| u32::from(wm) * 60);
        for (code, entry) in current {
            if !is_krx_regular_minute(entry.m) {
                continue;
            }
            latest_sec = Some(latest_sec.map_or(entry.c, |prev| prev.max(entry.c)));
            current_map.entry(code).or_default().push(entry);
            by_stock.entry(code).or_default();
        }
        let mut map = HashMap::new();
        for (code, finished) in by_stock {
            let entries = current_map.get(&code).map_or(&[][..], Vec::as_slice);
            let cached = (!finished.is_empty()).then(|| CachedFinishedStock {
                finished: Arc::new(aggregate_finished(&finished)),
                merged: finished,
            });
            if let Some(built) = KrxStockQuoteCells::build_with_cached(cached.as_ref(), entries) {
                map.insert(code, Arc::new(built));
            }
        }
        let mut published = self.published.write().unwrap_or_else(|e| e.into_inner());
        published.day = Some(day);
        published.generation = published.generation.wrapping_add(1);
        published.finished_generation = published.finished_generation.wrapping_add(1);
        published.watermark_minute = watermark_minute;
        published.latest_sec = latest_sec;
        published.stocks = QuoteCellStocks::from_entries(map);
    }

    pub fn poll(&self, dir: &Path) {
        self.poll_at(dir, self.clock.now().unix());
    }

    pub fn poll_at(&self, dir: &Path, now_unix: i64) {
        let Some((day, folder)) = newest_day_folder(dir) else { return };
        let mut reading = self.reading.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed: HashSet<StockCode> = HashSet::new();
        let mut finished_changed_stocks: HashSet<StockCode> = HashSet::new();
        let mut finished_changed = false;
        let mut bounds_changed = false;
        let day_changed = reading.day != Some(day);
        if day_changed {
            *reading = Reading { day: Some(day), keys: BTreeMap::new(), cached_finished: HashMap::new() };
            finished_changed = true;
        }

        let key_names = discover_key_names(&folder);
        let vanished: Vec<String> = reading.keys.keys().filter(|name| !key_names.contains(*name)).cloned().collect();
        for name in vanished {
            if let Some(gone) = reading.keys.remove(&name) {
                if !gone.finished.is_empty() {
                    finished_changed = true;
                }
                for code in gone.finished.into_keys() {
                    finished_changed_stocks.insert(code);
                    changed.insert(code);
                }
                changed.extend(gone.current.into_keys());
                bounds_changed = true;
            }
        }

        for key_name in key_names {
            let key_state = reading.keys.entry(key_name.clone()).or_default();
            let current_path = folder.join(&key_name).join(QUOTE_CELL_CURRENT_FILE);
            let stamp = FileStamp::of(&current_path);
            if stamp != key_state.current_stamp {
                key_state.current_stamp = stamp;
                key_state.current_written_at = None;
                let previous_current = std::mem::take(&mut key_state.current);
                key_state.max_current_sec = None;
                if stamp.is_some() {
                    match read_live_quote_cell_current_envelope(&current_path) {
                        Ok(Some(envelope)) => {
                            key_state.current_written_at = Some(envelope.header.written_at);
                            let snapshot = envelope.body;
                            if let Some(sealed) = snapshot.sealed_minute {
                                let capped = sealed.min(KRX_REGULAR_CLOSE_MINUTE);
                                key_state.sealed_minute = Some(key_state.sealed_minute.map_or(capped, |prev| prev.max(capped)));
                            }
                            for (symbol, entry) in snapshot.cells {
                                if !is_krx_regular_minute(entry.m) {
                                    continue;
                                }
                                let Ok(code) = StockCode::parse(&symbol) else {
                                    continue;
                                };
                                key_state.max_current_sec = Some(key_state.max_current_sec.map_or(entry.c, |prev| prev.max(entry.c)));
                                if previous_current.get(&code) != Some(&entry) {
                                    changed.insert(code);
                                }
                                key_state.current.insert(code, entry);
                            }
                        }
                        Ok(None) => {}
                        Err(error) => {
                            self.errors.fetch_add(1, Ordering::Relaxed);
                            tracing::warn!(path = %current_path.display(), %error, "장중 호가 셀 진행 파일을 읽지 못했습니다");
                        }
                    }
                }
                for code in previous_current.into_keys() {
                    if !key_state.current.contains_key(&code) {
                        changed.insert(code);
                    }
                }
                bounds_changed = true;
            }

            let feed_path = folder.join(format!("{key_name}.{FEED_EXTENSION}"));
            if feed_path.is_file() {
                let tail = key_state.tail.get_or_insert_with(Tail::fresh);
                if let Some((reset, lines)) = read_tail(&feed_path, tail, &self.errors) {
                    if reset {
                        if !key_state.finished.is_empty() {
                            finished_changed = true;
                        }
                        for (code, _) in key_state.finished.drain() {
                            finished_changed_stocks.insert(code);
                            changed.insert(code);
                        }
                        key_state.max_finished_minute = None;
                        key_state.max_finished_sec = None;
                        bounds_changed = true;
                    }
                    for line in lines {
                        if line.m < KRX_REGULAR_OPEN_MINUTE || line.m >= SCREENER_QUOTE_MAX_MINUTE {
                            continue;
                        }
                        let Ok(code) = StockCode::parse(&line.s) else {
                            continue;
                        };
                        let cell = if is_krx_regular_minute(line.m) { line.cell() } else { QuoteCell::EMPTY };
                        let incoming = (line.c, cell);
                        key_state
                            .finished
                            .entry(code)
                            .or_default()
                            .entry(line.m)
                            .and_modify(|existing| *existing = merge_minute_quote_cell(*existing, incoming))
                            .or_insert(incoming);
                        key_state.max_finished_minute = Some(key_state.max_finished_minute.map_or(line.m, |prev| prev.max(line.m)));
                        key_state.max_finished_sec = Some(key_state.max_finished_sec.map_or(line.c, |prev| prev.max(line.c)));
                        finished_changed_stocks.insert(code);
                        changed.insert(code);
                        finished_changed = true;
                        bounds_changed = true;
                    }
                }
            } else if key_state.tail.is_some() {
                key_state.tail = None;
                if !key_state.finished.is_empty() {
                    finished_changed = true;
                }
                for (code, _) in key_state.finished.drain() {
                    finished_changed_stocks.insert(code);
                    changed.insert(code);
                }
                key_state.max_finished_minute = None;
                key_state.max_finished_sec = None;
                bounds_changed = true;
            }
        }

        if changed.is_empty() && !day_changed && !bounds_changed {
            let watermark_minute = compute_watermark_minute(&reading.keys, now_unix);
            if watermark_minute > self.published.read().unwrap_or_else(|e| e.into_inner()).watermark_minute {
                let mut published = self.published.write().unwrap_or_else(|e| e.into_inner());
                if watermark_minute > published.watermark_minute {
                    published.generation = published.generation.wrapping_add(1);
                    published.watermark_minute = watermark_minute;
                }
            }
            return;
        }

        for key_state in reading.keys.values_mut() {
            if key_state.max_finished_minute.is_none() && !key_state.finished.is_empty() {
                key_state.recompute_finished_bounds();
            }
        }

        let mut finished_rebuilds = 0usize;
        let Reading { keys, cached_finished, .. } = &mut *reading;
        for &code in &finished_changed_stocks {
            let merged = merged_finished_for_stock(keys, &code);
            if merged.is_empty() {
                cached_finished.remove(&code);
            } else {
                let finished = Arc::new(aggregate_finished(&merged));
                cached_finished.insert(code, CachedFinishedStock { merged, finished });
            }
            finished_rebuilds += 1;
        }

        let rebuilt: Vec<(StockCode, Option<Arc<KrxStockQuoteCells>>)> = changed
            .into_iter()
            .map(|code| {
                let current_entries: Vec<CurrentQuoteCellEntry> = keys
                    .values()
                    .filter_map(|key| key.current.get(&code).copied())
                    .collect();
                (code, KrxStockQuoteCells::build_with_cached(cached_finished.get(&code), &current_entries).map(Arc::new))
            })
            .collect();

        let watermark_minute = compute_watermark_minute(keys, now_unix);
        let latest_sec = keys
            .values()
            .flat_map(|key| [key.max_finished_sec, key.max_current_sec])
            .flatten()
            .max();

        let mut published = self.published.write().unwrap_or_else(|e| e.into_inner());
        let next_gen = published.generation.wrapping_add(1);
        let next_finished_gen = if finished_changed {
            published.finished_generation.wrapping_add(1)
        } else {
            published.finished_generation
        };
        if day_changed {
            *published = Published {
                day: Some(day),
                generation: next_gen,
                finished_generation: next_finished_gen,
                watermark_minute,
                latest_sec,
                stocks: QuoteCellStocks::new(),
            };
        } else {
            published.generation = next_gen;
            published.finished_generation = next_finished_gen;
            published.watermark_minute = match (published.watermark_minute, watermark_minute) {
                (Some(prev), Some(next)) => Some(prev.max(next)),
                (Some(prev), None) => Some(prev),
                (None, next) => next,
            };
            published.latest_sec = latest_sec;
        }
        let rebuilt_stocks = rebuilt.len();
        let cloned_map_entries = published.stocks.apply(rebuilt);
        #[cfg(test)]
        {
            *self.last_stats.lock().unwrap_or_else(|e| e.into_inner()) = PollStats {
                rebuilt_stocks,
                finished_rebuilds,
                cloned_map_entries,
            };
        }
        let _ = (rebuilt_stocks, finished_rebuilds, cloned_map_entries);
    }
}

fn merged_finished_for_stock(
    keys: &BTreeMap<String, KeyQuoteCells>,
    code: &StockCode,
) -> BTreeMap<u16, (u32, QuoteCell)> {
    let mut merged: BTreeMap<u16, (u32, QuoteCell)> = BTreeMap::new();
    for minutes in keys.values().filter_map(|key| key.finished.get(code)) {
        for (&minute, &incoming) in minutes {
            merged
                .entry(minute)
                .and_modify(|existing| *existing = merge_minute_quote_cell(*existing, incoming))
                .or_insert(incoming);
        }
    }
    merged
}

fn compute_watermark_minute(keys: &BTreeMap<String, KeyQuoteCells>, now_unix: i64) -> Option<u16> {
    let mut stock_latest_minute: HashMap<StockCode, u16> = HashMap::new();
    for key in keys.values() {
        for (&code, minutes) in &key.finished {
            if let Some((&last_min, _)) = minutes.iter().next_back() {
                stock_latest_minute
                    .entry(code)
                    .and_modify(|prev| *prev = (*prev).max(last_min))
                    .or_insert(last_min);
            }
        }
    }
    let mut min_watermark: Option<u16> = None;
    for key in keys.values() {
        let still_active = if key.finished.is_empty() {
            key.current_written_at
                .is_some_and(|written_at| now_unix.saturating_sub(written_at) <= SILENT_KEY_STALE_SECS)
        } else {
            key.finished.iter().any(|(code, minutes)| {
                minutes
                    .iter()
                    .next_back()
                    .is_some_and(|(&last_min, _)| stock_latest_minute.get(code).is_none_or(|&global_max| last_min >= global_max))
            })
        };
        if !still_active {
            continue;
        }
        let Some(sealed) = key.sealed_minute.or(key.max_finished_minute) else {
            continue;
        };
        let wm = sealed.saturating_add(1).min(SCREENER_QUOTE_MAX_MINUTE);
        min_watermark = Some(min_watermark.map_or(wm, |prev| prev.min(wm)));
    }
    min_watermark
}

fn newest_day_folder(dir: &Path) -> Option<(KstDate, PathBuf)> {
    let entries = fs::read_dir(dir.join(DataKind::QuoteCellLive.folder())).ok()?;
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let day = KstDate::parse_yyyymmdd(entry.file_name().to_str()?)?;
            Some((day, entry.path()))
        })
        .max_by_key(|(day, _)| *day)
}

fn discover_key_names(folder: &Path) -> BTreeSet<String> {
    let Ok(entries) = fs::read_dir(folder) else {
        return BTreeSet::new();
    };
    let suffix = format!(".{FEED_EXTENSION}");
    let mut names = BTreeSet::new();
    for entry in entries.filter_map(Result::ok) {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if let Some(stem) = name.strip_suffix(&suffix) {
            if !stem.is_empty() && path.is_file() {
                names.insert(stem.to_owned());
            }
        } else if path.is_dir() && path.join(QUOTE_CELL_CURRENT_FILE).is_file() {
            names.insert(name);
        }
    }
    names
}

fn head_matches(file: &mut File, head: &[u8]) -> bool {
    let mut seen = vec![0; head.len()];
    file.seek(SeekFrom::Start(0)).and_then(|_| file.read_exact(&mut seen)).is_ok() && seen == head
}

fn header_problem(line: &[u8]) -> Option<String> {
    let header: Header = match serde_json::from_slice(line) {
        Ok(header) => header,
        Err(e) => return Some(e.to_string()),
    };
    if header.format_version != FORMAT_VERSION {
        return Some(format!("모르는 형식 버전 {}", header.format_version));
    }
    (header.kind != DataKind::QuoteCellLive).then(|| "폴더와 자료 종류가 다릅니다".to_owned())
}

fn read_tail(path: &Path, tail: &mut Tail, errors: &AtomicU64) -> Option<(bool, Vec<QuoteCellFeedLine>)> {
    let mut file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let (len, identity) = (meta.len(), file_identity(&meta));
    let reset = tail.identity != identity || len < tail.offset || !head_matches(&mut file, &tail.head);
    if reset {
        *tail = Tail { identity, ..Tail::fresh() };
    }
    if tail.rejected || len == tail.offset {
        return reset.then(|| (true, Vec::new()));
    }
    let mut chunk = Vec::new();
    file.seek(SeekFrom::Start(tail.offset)).and_then(|_| file.read_to_end(&mut chunk)).ok()?;
    let complete = chunk.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
    let mut lines = Vec::new();
    let mut header_pending = tail.offset == 0;
    let mut line_end = 0;
    for raw in chunk[..complete].split(|b| *b == b'\n') {
        line_end += raw.len() + 1;
        if raw.is_empty() {
            continue;
        }
        if header_pending {
            header_pending = false;
            tail.head = chunk[..line_end].to_vec();
            if let Some(reason) = header_problem(raw) {
                errors.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(path = %path.display(), %reason, "장중 호가 셀 파일의 머리를 읽지 못했습니다");
                tail.rejected = true;
                return Some((reset, Vec::new()));
            }
            continue;
        }
        match serde_json::from_slice::<QuoteCellFeedLine>(raw) {
            Ok(line) => lines.push(line),
            Err(e) => {
                errors.fetch_add(1, Ordering::Relaxed);
                tracing::warn!(path = %path.display(), error = %e, "장중 호가 셀 파일의 줄을 건너뜁니다");
            }
        }
    }
    tail.offset += complete as u64;
    Some((reset, lines))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::kst;
    use crate::shared_data::quote_cell::{CurrentQuoteCells, LiveQuoteCellWriter, read_live_quote_cell_current};

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn cell(ask_p: u32, ask_q: u32, bid_p: u32, bid_q: u32, tot_ask: u32, tot_bid: u32) -> QuoteCell {
        QuoteCell {
            ask_price_won: ask_p,
            ask_qty: ask_q,
            bid_price_won: bid_p,
            bid_qty: bid_q,
            tot_ask,
            tot_bid,
        }
    }

    #[test]
    fn tails_finished_feed_and_current_snapshot_and_computes_watermark() {
        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let code_a = StockCode::parse("005930").unwrap();
        let code_b = StockCode::parse("000660").unwrap();

        let mut w1 = LiveQuoteCellWriter::open(dir.path(), &date, "k1", 100).unwrap();
        let mut w2 = LiveQuoteCellWriter::open(dir.path(), &date, "k2", 100).unwrap();
        w1.append_cell("005930", 540, 540 * 60 + 50, cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000)).unwrap();
        w1.append_cell("005930", 541, 541 * 60 + 50, cell(70_100, 3_000, 70_000, 1_500, 6_000, 8_000)).unwrap();
        w2.append_cell("000660", 540, 540 * 60 + 55, cell(200_000, 500, 199_500, 400, 2_000, 3_000)).unwrap();

        let mut cur = CurrentQuoteCells::default();
        cur.cells.insert("005930".into(), CurrentQuoteCellEntry::new(542, 542 * 60 + 20, cell(70_200, 5_000, 70_100, 2_500, 7_000, 9_500)));
        w1.write_current(&cur, 200).unwrap();

        let book = QuoteCellBook::new();
        book.poll(dir.path());

        let snap = book.snapshot();
        assert_eq!(snap.day, Some(d));
        assert_eq!(snap.watermark_minute, Some(541));
        assert_eq!(snap.cell_at(&code_a, 0, 540, false), cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000));
        assert_eq!(snap.cell_at(&code_a, 0, 541, false), cell(70_100, 3_000, 70_000, 1_500, 6_000, 8_000));
        assert_eq!(snap.cell_at(&code_a, 0, 542, false), QuoteCell::EMPTY);
        assert_eq!(snap.cell_at(&code_a, 0, 542, true), cell(70_200, 5_000, 70_100, 2_500, 7_000, 9_500));
        assert_eq!(snap.cell_at(&code_a, 2, 540, false), cell(70_100, 3_000, 70_000, 1_500, 6_000, 8_000));
        assert_eq!(snap.cell_at(&code_a, 2, 540, true), cell(70_200, 5_000, 70_100, 2_500, 7_000, 9_500));
        assert_eq!(snap.cell_at(&code_b, 0, 540, false), cell(200_000, 500, 199_500, 400, 2_000, 3_000));

        w2.append_cell("000660", 541, 541 * 60 + 55, QuoteCell::EMPTY).unwrap();
        book.poll(dir.path());
        let snap2 = book.snapshot();
        assert_eq!(snap2.watermark_minute, Some(542));
        assert_eq!(snap2.cell_at(&code_b, 0, 541, false), QuoteCell::EMPTY);
    }

    #[test]
    fn handover_merges_boundary_minute_by_close_sec_and_unblocks_watermark() {
        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let code = StockCode::parse("005930").unwrap();

        let mut old_key = LiveQuoteCellWriter::open(dir.path(), &date, "k1", 100).unwrap();
        let mut spare_key = LiveQuoteCellWriter::open(dir.path(), &date, "spare1", 100).unwrap();
        old_key.append_cell("005930", 540, 540 * 60 + 20, cell(70_000, 4_000, 69_900, 1_000, 5_000, 4_000)).unwrap();
        spare_key.append_cell("005930", 540, 540 * 60 + 50, cell(70_100, 2_000, 70_000, 3_000, 6_000, 9_000)).unwrap();
        spare_key.append_cell("005930", 541, 541 * 60 + 50, cell(70_200, 1_000, 70_100, 1_000, 3_000, 2_000)).unwrap();

        let book = QuoteCellBook::new();
        book.poll(dir.path());
        let snap = book.snapshot();

        assert_eq!(snap.cell_at(&code, 0, 540, false), cell(70_000, 4_000, 70_000, 3_000, 6_000, 9_000));
        assert_eq!(snap.watermark_minute, Some(542));
    }

    #[test]
    fn handover_later_invalid_minute_clears_earlier_key_cell() {
        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let code = StockCode::parse("005930").unwrap();

        let mut old_key = LiveQuoteCellWriter::open(dir.path(), &date, "k1", 100).unwrap();
        let mut spare_key = LiveQuoteCellWriter::open(dir.path(), &date, "spare1", 100).unwrap();
        old_key.append_cell("005930", 540, 540 * 60 + 20, cell(70_000, 4_000, 69_900, 1_000, 5_000, 4_000)).unwrap();
        spare_key.append_cell("005930", 540, 540 * 60 + 55, QuoteCell::EMPTY).unwrap();

        let book = QuoteCellBook::new();
        book.poll(dir.path());
        let snap = book.snapshot();

        assert_eq!(snap.cell_at(&code, 0, 540, false), QuoteCell::EMPTY);
        assert_eq!(snap.watermark_minute, Some(541));
    }

    #[test]
    fn finished_generation_tracks_late_finished_cells_but_ignores_current_only_updates() {
        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let code_a = StockCode::parse("005930").unwrap();
        let code_b = StockCode::parse("000660").unwrap();

        let mut w1 = LiveQuoteCellWriter::open(dir.path(), &date, "k1", 100).unwrap();
        w1.append_cell("005930", 600, 600 * 60 + 50, cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000)).unwrap();

        let book = QuoteCellBook::new();
        book.poll(dir.path());
        let s1 = book.snapshot();
        assert_eq!(s1.watermark_minute, Some(601));
        assert_eq!(s1.cell_at(&code_a, 0, 600, false), cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000));
        assert_eq!(s1.cell_at(&code_b, 0, 600, false), QuoteCell::EMPTY);

        let mut cur = CurrentQuoteCells::default();
        cur.cells.insert("005930".into(), CurrentQuoteCellEntry::new(601, 601 * 60 + 10, cell(70_100, 1_500, 70_000, 900, 4_000, 3_000)));
        w1.write_current(&cur, 200).unwrap();
        book.poll(dir.path());
        let s2 = book.snapshot();
        assert_eq!(s2.watermark_minute, Some(601));
        assert!(s2.generation > s1.generation);
        assert_eq!(s2.finished_generation, s1.finished_generation);

        w1.append_cell("000660", 600, 600 * 60 + 55, cell(200_000, 3_000, 199_500, 2_000, 9_000, 8_000)).unwrap();
        book.poll(dir.path());
        let s3 = book.snapshot();
        assert_eq!(s3.watermark_minute, Some(601));
        assert!(s3.finished_generation > s2.finished_generation);
        assert_eq!(s3.cell_at(&code_b, 0, 600, false), cell(200_000, 3_000, 199_500, 2_000, 9_000, 8_000));
    }

    #[test]
    fn watermark_is_monotonic_within_same_day_when_late_key_flushes_earlier_minutes_and_resets_next_day() {
        let dir = tempfile::tempdir().unwrap();
        let d1 = day(2026, 12, 3);
        let d2 = day(2026, 12, 4);
        let date1 = d1.yyyymmdd();
        let date2 = d2.yyyymmdd();

        let mut w1 = LiveQuoteCellWriter::open(dir.path(), &date1, "k1", 100).unwrap();
        let mut w2 = LiveQuoteCellWriter::open(dir.path(), &date1, "k2", 100).unwrap();
        w1.append_cell("005930", 600, 600 * 60 + 50, cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000)).unwrap();

        let book = QuoteCellBook::new();
        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(601));

        w2.append_cell("000660", 599, 599 * 60 + 50, cell(200_000, 500, 199_500, 400, 2_000, 3_000)).unwrap();
        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(601));

        w2.append_cell("000660", 600, 600 * 60 + 50, cell(200_500, 600, 200_000, 500, 2_500, 3_500)).unwrap();
        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(601));

        w1.append_cell("005930", 601, 601 * 60 + 50, cell(70_100, 2_100, 70_000, 1_100, 5_100, 4_100)).unwrap();
        w2.append_cell("000660", 601, 601 * 60 + 50, cell(201_000, 700, 200_500, 600, 2_600, 3_600)).unwrap();
        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(602));

        let mut next_day_w = LiveQuoteCellWriter::open(dir.path(), &date2, "k1", 100).unwrap();
        next_day_w.append_cell("005930", 540, 540 * 60 + 50, cell(71_000, 1_000, 70_900, 900, 3_000, 2_000)).unwrap();
        book.poll(dir.path());
        let next_snap = book.snapshot();
        assert_eq!(next_snap.day, Some(d2));
        assert_eq!(next_snap.watermark_minute, Some(541));
    }

    #[test]
    fn post_close_minutes_do_not_alter_confirmed_closing_buckets_and_match_closed_sidecar() {
        use crate::shared_data::quote_cell::{aggregate_quote_day, extract_screener_day_quote_cells};
        use crate::shared_data::{Ladder, LevelQty, QuoteMinute, VenueQuote};

        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let code = StockCode::parse("005930").unwrap();
        let mk_minute = |minute: u16, ask_p: i64, ask_q: i64, bid_p: i64, bid_q: i64| QuoteMinute {
            minute,
            close_sec: u32::from(minute) * 60 + 40,
            single_price: false,
            combined: VenueQuote::default(),
            krx: VenueQuote {
                close: Ladder { asks: vec![LevelQty(ask_p, ask_q)], bids: vec![LevelQty(bid_p, bid_q)] },
                peak: Ladder::default(),
                price_max: Ladder { asks: vec![LevelQty(ask_p, ask_q)], bids: vec![LevelQty(bid_p, bid_q)] },
            },
            nxt: VenueQuote::default(),
        };
        let raw_minutes = vec![
            mk_minute(915, 70_100, 1_000, 70_000, 900),
            mk_minute(930, 70_200, 2_000, 70_100, 1_500),
            mk_minute(931, 70_500, 99_000, 70_400, 88_000),
            mk_minute(959, 70_600, 77_000, 70_500, 66_000),
        ];

        let mut writer = LiveQuoteCellWriter::open(dir.path(), &date, "k1", 100).unwrap();
        let feed_lines: Vec<QuoteCellFeedLine> = raw_minutes
            .iter()
            .map(|m| QuoteCellFeedLine::new("005930".to_owned(), m.minute, m.close_sec, QuoteCell::from_quote_minute_for_merge(m)))
            .collect();
        writer.append_cells(&feed_lines).unwrap();

        let book = QuoteCellBook::new();
        book.poll(dir.path());
        let snap = book.snapshot();
        assert_eq!(snap.watermark_minute, Some(931));

        let mut sidecar_map = BTreeMap::new();
        sidecar_map.insert("005930".to_owned(), extract_screener_day_quote_cells(&raw_minutes));
        for (idx, period) in ClosedMinutePeriod::ALL.into_iter().enumerate() {
            let sidecar = aggregate_quote_day(d, period, &sidecar_map, 100);
            for (bucket, expected_cell) in sidecar.stock_cells("005930") {
                assert_eq!(snap.cell_at(&code, idx, bucket, false), expected_cell, "period={period:?} bucket={bucket}");
            }
        }
        assert_eq!(snap.cell_at(&code, 6, 900, false), cell(70_200, 2_000, 70_100, 1_500, 2_000, 1_500));
        assert_eq!(snap.cell_at(&code, 5, 930, false), cell(70_200, 2_000, 70_100, 1_500, 2_000, 1_500));
        assert_eq!(snap.cell_at(&code, 0, 931, false), QuoteCell::EMPTY);
    }

    #[test]
    fn three_key_handover_with_middle_empty_cell_is_order_independent() {
        let code = StockCode::parse("005930").unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let early = (540 * 60 + 10, cell(70_000, 9_000, 69_900, 1_000, 5_000, 4_000));
        let middle_empty = (540 * 60 + 25, QuoteCell::EMPTY);
        let late = (540 * 60 + 50, cell(70_100, 2_000, 70_000, 4_000, 6_000, 7_000));

        let expected = cell(70_000, 9_000, 70_000, 4_000, 6_000, 7_000);
        for order in [
            [early, middle_empty, late],
            [early, late, middle_empty],
            [middle_empty, early, late],
            [middle_empty, late, early],
            [late, early, middle_empty],
            [late, middle_empty, early],
        ] {
            let dir = tempfile::tempdir().unwrap();
            for (idx, (sec, c)) in order.into_iter().enumerate() {
                let mut w = LiveQuoteCellWriter::open(dir.path(), &date, &format!("k{idx}"), 100).unwrap();
                w.append_cell("005930", 540, sec, c).unwrap();
            }
            let book = QuoteCellBook::new();
            book.poll(dir.path());
            assert_eq!(book.snapshot().cell_at(&code, 0, 540, false), expected);
        }
    }

    #[test]
    fn sealed_minute_gates_watermark_supports_silent_keys_and_falls_back_for_legacy_files() {
        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let code_a = StockCode::parse("005930").unwrap();
        let code_b = StockCode::parse("000660").unwrap();

        let mut w1 = LiveQuoteCellWriter::open(dir.path(), &date, "k1", 100).unwrap();
        let mut w2_silent = LiveQuoteCellWriter::open(dir.path(), &date, "k2", 100).unwrap();
        w1.append_cell("005930", 600, 600 * 60 + 50, cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000)).unwrap();
        w1.write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(599) }, 200).unwrap();
        w2_silent.write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(600) }, 200).unwrap();

        let book = QuoteCellBook::new();
        book.poll_at(dir.path(), 200);
        let s1 = book.snapshot();
        assert_eq!(s1.watermark_minute, Some(600));
        assert_eq!(s1.cell_at(&code_a, 0, 600, false), cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000));
        assert_eq!(s1.cell_at(&code_b, 0, 600, false), QuoteCell::EMPTY);

        w1.append_cell("000660", 600, 600 * 60 + 55, cell(200_000, 3_000, 199_500, 2_000, 9_000, 8_000)).unwrap();
        w1.write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(600) }, 205).unwrap();
        book.poll_at(dir.path(), 205);
        let s2 = book.snapshot();
        assert_eq!(s2.watermark_minute, Some(601));
        assert_eq!(s2.cell_at(&code_b, 0, 600, false), cell(200_000, 3_000, 199_500, 2_000, 9_000, 8_000));

        let mut w3_late = LiveQuoteCellWriter::open(dir.path(), &date, "k3", 210).unwrap();
        w3_late.write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(599) }, 210).unwrap();
        book.poll_at(dir.path(), 210);
        assert_eq!(book.snapshot().watermark_minute, Some(601));

        w1.write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(601) }, 265).unwrap();
        w2_silent.write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(601) }, 265).unwrap();
        w3_late.write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(601) }, 265).unwrap();
        book.poll_at(dir.path(), 265);
        assert_eq!(book.snapshot().watermark_minute, Some(602));

        let legacy_dir = tempfile::tempdir().unwrap();
        let mut legacy_w = LiveQuoteCellWriter::open(legacy_dir.path(), &date, "old-k1", 100).unwrap();
        legacy_w.append_cell("005930", 600, 600 * 60 + 50, cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000)).unwrap();
        let legacy_cur_path = crate::shared_data::live_quote_cell_current_path(legacy_dir.path(), &date, "old-k1");
        fs::create_dir_all(legacy_cur_path.parent().unwrap()).unwrap();
        let legacy_json = serde_json::json!({
            "header": {
                "formatVersion": FORMAT_VERSION,
                "kind": "quoteCellLive",
                "observationDate": date,
                "asOf": 100,
                "writtenAt": 100,
                "sources": []
            },
            "body": { "cells": {} }
        });
        fs::write(&legacy_cur_path, serde_json::to_vec(&legacy_json).unwrap()).unwrap();

        let legacy_parsed = read_live_quote_cell_current(&legacy_cur_path).unwrap().unwrap();
        assert_eq!(legacy_parsed.sealed_minute, None);

        let legacy_book = QuoteCellBook::new();
        legacy_book.poll(legacy_dir.path());
        assert_eq!(legacy_book.snapshot().watermark_minute, Some(601));
    }

    #[tokio::test(start_paused = true)]
    async fn stale_premarket_silent_key_is_excluded_while_live_silent_key_gates_watermark() {
        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let clock = Clock::frozen(kst(d, 8, 30, 0));
        let book = QuoteCellBook::with_clock(clock.clone());

        let mut dead_premarket = LiveQuoteCellWriter::open(dir.path(), &date, "k-dead", clock.now().unix()).unwrap();
        dead_premarket
            .write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(508) }, clock.now().unix())
            .unwrap();
        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(509));

        clock.jump(31 * 60 + 10);
        let t_0901 = clock.now().unix();
        let mut active = LiveQuoteCellWriter::open(dir.path(), &date, "k-active", t_0901).unwrap();
        active.append_cell("005930", 540, 540 * 60 + 50, cell(70_000, 2_000, 69_900, 1_000, 5_000, 4_000)).unwrap();
        active
            .write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(540) }, t_0901)
            .unwrap();

        let mut live_silent = LiveQuoteCellWriter::open(dir.path(), &date, "k-silent", t_0901 - 60).unwrap();
        live_silent
            .write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(539) }, t_0901 - 60)
            .unwrap();

        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(540));

        live_silent
            .write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(540) }, t_0901)
            .unwrap();
        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(541));

        clock.jump(60);
        let t_0902 = clock.now().unix();
        active.append_cell("005930", 541, 541 * 60 + 50, cell(70_100, 2_000, 70_000, 1_000, 5_100, 4_100)).unwrap();
        active
            .write_current(&CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(541) }, t_0902)
            .unwrap();
        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(541));

        clock.jump(SILENT_KEY_STALE_SECS - 59);
        book.poll(dir.path());
        assert_eq!(book.snapshot().watermark_minute, Some(542));
    }

    #[test]
    fn partial_current_update_rebuilds_only_changed_stocks_and_reuses_finished_and_shards() {
        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let mut writer = LiveQuoteCellWriter::open(dir.path(), &date, "k1", 100).unwrap();
        let mut cur = CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(540) };
        let mut feed_lines = Vec::new();
        for i in 0..300u32 {
            let code = format!("{i:06}");
            feed_lines.push(QuoteCellFeedLine::new(
                code.clone(),
                540,
                540 * 60 + 50,
                cell(70_000 + i, 1000, 69_900 + i, 1000, 5000, 4000),
            ));
            cur.cells.insert(
                code,
                CurrentQuoteCellEntry::new(541, 541 * 60 + 10, cell(70_100 + i, 1200, 70_000 + i, 1100, 5200, 4200)),
            );
        }
        writer.append_cells(&feed_lines).unwrap();
        writer.write_current(&cur, 200).unwrap();

        let book = QuoteCellBook::new();
        book.poll_at(dir.path(), 200);
        let held = book.snapshot();
        let first_stats = book.last_poll_stats();
        assert_eq!(first_stats.rebuilt_stocks, 300);
        assert_eq!(first_stats.finished_rebuilds, 300);

        cur.cells.insert(
            "000001".to_owned(),
            CurrentQuoteCellEntry::new(541, 541 * 60 + 25, cell(70_500, 1500, 70_400, 1300, 6000, 5000)),
        );
        writer.write_current(&cur, 205).unwrap();
        book.poll_at(dir.path(), 205);
        let stats = book.last_poll_stats();
        assert_eq!(stats.rebuilt_stocks, 1);
        assert_eq!(stats.finished_rebuilds, 0);
        assert!(stats.cloned_map_entries < 20, "expected only one shard cloned, got {}", stats.cloned_map_entries);

        let updated = book.snapshot();
        let c0 = StockCode::parse("000000").unwrap();
        let c1 = StockCode::parse("000001").unwrap();
        assert_eq!(updated.cell_at(&c0, 0, 541, true), held.cell_at(&c0, 0, 541, true));
        assert_eq!(updated.cell_at(&c1, 0, 541, true), cell(70_500, 1500, 70_400, 1300, 6000, 5000));
        assert_eq!(held.cell_at(&c1, 0, 541, true), cell(70_101, 1200, 70_001, 1100, 5200, 4200));
    }

    #[test]
    #[ignore]
    fn bench_quote_cell_book_partial_current_update_2700_stocks() {
        let dir = tempfile::tempdir().unwrap();
        let d = day(2026, 12, 3);
        let date = d.yyyymmdd();
        let mut writer = LiveQuoteCellWriter::open(dir.path(), &date, "k1", 100).unwrap();
        let mut feed_lines = Vec::with_capacity(2700 * 60);
        let mut cur = CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(599) };
        for i in 0..2700u32 {
            let code = format!("{i:06}");
            for m in 540u16..600u16 {
                feed_lines.push(QuoteCellFeedLine::new(
                    code.clone(),
                    m,
                    u32::from(m) * 60 + 50,
                    cell(70_000 + i, 1000, 69_900 + i, 1000, 5000, 4000),
                ));
            }
            cur.cells.insert(
                code,
                CurrentQuoteCellEntry::new(600, 600 * 60 + 10, cell(70_100 + i, 1200, 70_000 + i, 1100, 5200, 4200)),
            );
        }
        writer.append_cells(&feed_lines).unwrap();
        writer.write_current(&cur, 200).unwrap();

        let book = QuoteCellBook::new();
        book.poll_at(dir.path(), 200);
        let held_snapshot = book.snapshot();
        assert_eq!(held_snapshot.day, Some(d));

        let mut total_rebuilt = 0usize;
        let mut total_finished_rebuilds = 0usize;
        let mut total_cloned_entries = 0usize;
        let started = std::time::Instant::now();
        for tick in 1..=20u32 {
            for i in 0..10u32 {
                let code = format!("{i:06}");
                cur.cells.insert(
                    code,
                    CurrentQuoteCellEntry::new(
                        600,
                        600 * 60 + 10 + tick,
                        cell(70_100 + i + tick, 1200 + tick, 70_000 + i, 1100, 5200 + tick, 4200),
                    ),
                );
            }
            writer.write_current(&cur, 200 + i64::from(tick)).unwrap();
            book.poll_at(dir.path(), 200 + i64::from(tick));
            let stats = book.last_poll_stats();
            total_rebuilt += stats.rebuilt_stocks;
            total_finished_rebuilds += stats.finished_rebuilds;
            total_cloned_entries += stats.cloned_map_entries;
        }
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        drop(held_snapshot);
        println!(
            "quote_cell_book_20x10_of_2700: rebuilt_stocks={total_rebuilt} finished_rebuilds={total_finished_rebuilds} cloned_map_entries={total_cloned_entries} elapsed_ms={elapsed_ms:.2}"
        );
    }
}
