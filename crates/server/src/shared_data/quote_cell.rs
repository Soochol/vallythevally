use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::ops::Range;
use std::path::{Path, PathBuf};

use domain::KstDate;
use serde::{Deserialize, Serialize};

use super::format::{Broker, DataKind, Envelope, FEED_EXTENSION, FORMAT_VERSION, Header, SourceKey};
use super::minute_closed::{
    ClosedDayStamp, ClosedMinutePeriod, KRX_REGULAR_CLOSE_MINUTE, closed_day_dir, closed_root, is_krx_regular_minute,
};
use super::quote_minutes::{CurrentQuotes, LevelQty, QuoteMinute};
use super::symbol_flow::complete_jsonl_prefix;
use super::write::{FeedWriter, write_snapshot_at};

pub const CLOSED_QUOTE_FORMAT_VERSION: u32 = 1;
pub const QUOTE_CELL_CURRENT_FILE: &str = "_current.json";
pub const QUOTE_CELL_LIVE_RETAIN_DAYS: usize = 7;
pub const SCREENER_QUOTE_MAX_MINUTE: u16 = KRX_REGULAR_CLOSE_MINUTE + 1;

pub const COL_ASK_PRICE_WON: u16 = 1 << 0;
pub const COL_ASK_QTY: u16 = 1 << 1;
pub const COL_BID_PRICE_WON: u16 = 1 << 2;
pub const COL_BID_QTY: u16 = 1 << 3;
pub const COL_TOT_ASK: u16 = 1 << 4;
pub const COL_TOT_BID: u16 = 1 << 5;
pub const PEAK_COLUMNS_MASK: u16 = COL_ASK_PRICE_WON | COL_ASK_QTY | COL_BID_PRICE_WON | COL_BID_QTY;
pub const TOTAL_COLUMNS_MASK: u16 = COL_TOT_ASK | COL_TOT_BID;
pub const ALL_COLUMNS_MASK: u16 = PEAK_COLUMNS_MASK | TOTAL_COLUMNS_MASK;

const MAGIC: [u8; 4] = *b"VQP1";
const HEADER_LEN: usize = 32;
const MINUTES_PER_DAY: u16 = 1440;
const BIT_ASK_PRICE_WON: u32 = 0;
const BIT_ASK_QTY: u32 = 1;
const BIT_BID_PRICE_WON: u32 = 2;
const BIT_BID_QTY: u32 = 3;
const BIT_TOT_ASK: u32 = 4;
const BIT_TOT_BID: u32 = 5;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct QuoteCell {
    pub ask_price_won: u32,
    pub ask_qty: u32,
    pub bid_price_won: u32,
    pub bid_qty: u32,
    pub tot_ask: u32,
    pub tot_bid: u32,
}

const _: () = assert!(std::mem::size_of::<QuoteCell>() == 24);

impl QuoteCell {
    pub const EMPTY: QuoteCell = QuoteCell {
        ask_price_won: 0,
        ask_qty: 0,
        bid_price_won: 0,
        bid_qty: 0,
        tot_ask: 0,
        tot_bid: 0,
    };

    pub const fn to_array(self) -> [u32; 6] {
        [
            self.ask_price_won,
            self.ask_qty,
            self.bid_price_won,
            self.bid_qty,
            self.tot_ask,
            self.tot_bid,
        ]
    }

    pub const fn from_array(values: [u32; 6]) -> QuoteCell {
        QuoteCell {
            ask_price_won: values[0],
            ask_qty: values[1],
            bid_price_won: values[2],
            bid_qty: values[3],
            tot_ask: values[4],
            tot_bid: values[5],
        }
        .normalized()
    }

    pub const fn normalized(self) -> QuoteCell {
        let (ask_price_won, ask_qty) = if self.ask_price_won > 0 && self.ask_qty > 0 {
            (self.ask_price_won, self.ask_qty)
        } else {
            (0, 0)
        };
        let (bid_price_won, bid_qty) = if self.bid_price_won > 0 && self.bid_qty > 0 {
            (self.bid_price_won, self.bid_qty)
        } else {
            (0, 0)
        };
        QuoteCell {
            ask_price_won,
            ask_qty,
            bid_price_won,
            bid_qty,
            tot_ask: self.tot_ask,
            tot_bid: self.tot_bid,
        }
    }

    pub const fn is_valid(self) -> bool {
        (self.ask_price_won == 0) == (self.ask_qty == 0) && (self.bid_price_won == 0) == (self.bid_qty == 0)
    }

    pub const fn has_ask(self) -> bool {
        self.ask_price_won > 0 && self.ask_qty > 0
    }

    pub const fn has_bid(self) -> bool {
        self.bid_price_won > 0 && self.bid_qty > 0
    }

    pub const fn has_peak(self) -> bool {
        self.has_ask() || self.has_bid()
    }

    pub const fn has_totals(self) -> bool {
        self.tot_ask > 0 || self.tot_bid > 0
    }

    pub const fn is_empty(self) -> bool {
        !self.has_peak() && !self.has_totals()
    }

    pub const fn ask_won(self) -> u64 {
        self.ask_price_won as u64 * self.ask_qty as u64
    }

    pub const fn bid_won(self) -> u64 {
        self.bid_price_won as u64 * self.bid_qty as u64
    }

    pub fn from_quote_minute_for_merge(minute: &QuoteMinute) -> QuoteCell {
        let (ask_price_won, ask_qty) = best_ask_level(&minute.krx.price_max.asks);
        let (bid_price_won, bid_qty) = best_bid_level(&minute.krx.price_max.bids);
        let (tot_ask, tot_bid) = if minute.single_price || minute.krx.close.is_empty() {
            (0, 0)
        } else {
            (
                saturate_i64_to_u32(minute.krx.close.ask_total()),
                saturate_i64_to_u32(minute.krx.close.bid_total()),
            )
        };
        QuoteCell {
            ask_price_won,
            ask_qty,
            bid_price_won,
            bid_qty,
            tot_ask,
            tot_bid,
        }
        .normalized()
    }

    pub const fn finalize_merged(self) -> QuoteCell {
        let normalized = self.normalized();
        if normalized.has_totals() {
            normalized
        } else {
            QuoteCell::EMPTY
        }
    }

    pub fn from_quote_minute(minute: &QuoteMinute) -> QuoteCell {
        Self::from_quote_minute_for_merge(minute).finalize_merged()
    }

    pub fn fold(self, next: QuoteCell) -> QuoteCell {
        fold_quote_cell(self, next)
    }
}

fn level_price_u32(price: i64) -> Option<u32> {
    if price <= 0 {
        return None;
    }
    u32::try_from(price).ok()
}

fn saturate_i64_to_u32(value: i64) -> u32 {
    if value <= 0 {
        0
    } else {
        u32::try_from(value).unwrap_or(u32::MAX)
    }
}

fn best_ask_level(levels: &[LevelQty]) -> (u32, u32) {
    let mut best_price = 0u32;
    let mut best_qty = 0u32;
    for &LevelQty(raw_price, raw_qty) in levels {
        let Some(price) = level_price_u32(raw_price) else {
            continue;
        };
        let qty = saturate_i64_to_u32(raw_qty);
        if qty == 0 {
            continue;
        }
        if best_qty == 0 || qty > best_qty || (qty == best_qty && price < best_price) {
            best_price = price;
            best_qty = qty;
        }
    }
    (best_price, best_qty)
}

fn best_bid_level(levels: &[LevelQty]) -> (u32, u32) {
    let mut best_price = 0u32;
    let mut best_qty = 0u32;
    for &LevelQty(raw_price, raw_qty) in levels {
        let Some(price) = level_price_u32(raw_price) else {
            continue;
        };
        let qty = saturate_i64_to_u32(raw_qty);
        if qty == 0 {
            continue;
        }
        if best_qty == 0 || qty > best_qty || (qty == best_qty && price > best_price) {
            best_price = price;
            best_qty = qty;
        }
    }
    (best_price, best_qty)
}

fn fold_ask(a_price: u32, a_qty: u32, b_price: u32, b_qty: u32) -> (u32, u32) {
    if a_qty == 0 {
        (b_price, b_qty)
    } else if b_qty == 0 {
        (a_price, a_qty)
    } else if b_qty > a_qty || (b_qty == a_qty && b_price < a_price) {
        (b_price, b_qty)
    } else {
        (a_price, a_qty)
    }
}

fn fold_bid(a_price: u32, a_qty: u32, b_price: u32, b_qty: u32) -> (u32, u32) {
    if a_qty == 0 {
        (b_price, b_qty)
    } else if b_qty == 0 {
        (a_price, a_qty)
    } else if b_qty > a_qty || (b_qty == a_qty && b_price > a_price) {
        (b_price, b_qty)
    } else {
        (a_price, a_qty)
    }
}

pub fn fold_quote_cell(acc: QuoteCell, next: QuoteCell) -> QuoteCell {
    let a = acc.normalized();
    let b = next.normalized();
    let (ask_price_won, ask_qty) = fold_ask(a.ask_price_won, a.ask_qty, b.ask_price_won, b.ask_qty);
    let (bid_price_won, bid_qty) = fold_bid(a.bid_price_won, a.bid_qty, b.bid_price_won, b.bid_qty);
    let (tot_ask, tot_bid) = if b.has_totals() {
        (b.tot_ask, b.tot_bid)
    } else {
        (a.tot_ask, a.tot_bid)
    };
    QuoteCell {
        ask_price_won,
        ask_qty,
        bid_price_won,
        bid_qty,
        tot_ask,
        tot_bid,
    }
}

pub fn merge_minute_quote_cell(first: (u32, QuoteCell), second: (u32, QuoteCell)) -> (u32, QuoteCell) {
    let ((winner_sec, winner_raw), (_, loser_raw)) = if second.0 >= first.0 {
        (second, first)
    } else {
        (first, second)
    };
    let winner = winner_raw.normalized();
    let loser = loser_raw.normalized();
    let (ask_price_won, ask_qty) = fold_ask(loser.ask_price_won, loser.ask_qty, winner.ask_price_won, winner.ask_qty);
    let (bid_price_won, bid_qty) = fold_bid(loser.bid_price_won, loser.bid_qty, winner.bid_price_won, winner.bid_qty);
    (
        winner_sec,
        QuoteCell {
            ask_price_won,
            ask_qty,
            bid_price_won,
            bid_qty,
            tot_ask: winner.tot_ask,
            tot_bid: winner.tot_bid,
        },
    )
}

fn extract_quote_cells_with(minutes: &[QuoteMinute], keep: impl Fn(u16) -> bool) -> BTreeMap<u16, QuoteCell> {
    let mut merged: BTreeMap<u16, (u32, QuoteCell)> = BTreeMap::new();
    for minute in minutes {
        if !keep(minute.minute) {
            continue;
        }
        let incoming = (minute.close_sec, QuoteCell::from_quote_minute_for_merge(minute));
        merged
            .entry(minute.minute)
            .and_modify(|existing| *existing = merge_minute_quote_cell(*existing, incoming))
            .or_insert(incoming);
    }
    merged
        .into_iter()
        .filter_map(|(minute, (_, cell))| {
            let finalized = cell.finalize_merged();
            (!finalized.is_empty()).then_some((minute, finalized))
        })
        .collect()
}

pub fn extract_day_quote_cells(minutes: &[QuoteMinute]) -> BTreeMap<u16, QuoteCell> {
    extract_quote_cells_with(minutes, |minute| minute < MINUTES_PER_DAY)
}

pub fn extract_screener_day_quote_cells(minutes: &[QuoteMinute]) -> BTreeMap<u16, QuoteCell> {
    extract_quote_cells_with(minutes, is_krx_regular_minute)
}

pub fn aggregate_quote_cells(period: ClosedMinutePeriod, minutes: &BTreeMap<u16, QuoteCell>) -> Vec<(u16, QuoteCell)> {
    let step = period.minutes();
    let mut aggregated: Vec<(u16, QuoteCell)> = Vec::new();
    for (&minute, &cell) in minutes {
        if minute >= MINUTES_PER_DAY {
            continue;
        }
        let normalized = cell.normalized();
        if normalized.is_empty() {
            continue;
        }
        let bucket = minute - (minute % step);
        match aggregated.last_mut() {
            Some((last_bucket, last_cell)) if *last_bucket == bucket => {
                *last_cell = fold_quote_cell(*last_cell, normalized);
            }
            _ => aggregated.push((bucket, normalized)),
        }
    }
    aggregated
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuoteCellFeedLine {
    pub s: String,
    pub m: u16,
    pub c: u32,
    pub k: [u32; 6],
}

impl QuoteCellFeedLine {
    pub fn new(symbol: String, minute: u16, close_sec: u32, cell: QuoteCell) -> Self {
        Self { s: symbol, m: minute, c: close_sec, k: cell.normalized().to_array() }
    }

    pub const fn cell(&self) -> QuoteCell {
        QuoteCell::from_array(self.k)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CurrentQuoteCellEntry {
    pub m: u16,
    pub c: u32,
    pub k: [u32; 6],
}

impl CurrentQuoteCellEntry {
    pub const fn new(minute: u16, close_sec: u32, cell: QuoteCell) -> Self {
        Self { m: minute, c: close_sec, k: cell.normalized().to_array() }
    }

    pub const fn cell(&self) -> QuoteCell {
        QuoteCell::from_array(self.k)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentQuoteCells {
    #[serde(default)]
    pub cells: BTreeMap<String, CurrentQuoteCellEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sealed_minute: Option<u16>,
}

impl CurrentQuoteCells {
    pub fn from_current_quotes(current: &CurrentQuotes) -> CurrentQuoteCells {
        Self::from_current_quotes_with_sealed(current, None)
    }

    pub fn from_current_quotes_with_sealed(current: &CurrentQuotes, sealed_minute: Option<u16>) -> CurrentQuoteCells {
        let mut cells = BTreeMap::new();
        for (symbol, minute) in &current.minutes {
            if !is_krx_regular_minute(minute.minute) {
                continue;
            }
            let cell = QuoteCell::from_quote_minute(minute);
            cells.insert(symbol.clone(), CurrentQuoteCellEntry::new(minute.minute, minute.close_sec, cell));
        }
        CurrentQuoteCells { cells, sealed_minute }
    }
}

pub fn live_quote_cell_root(shared_dir: &Path) -> PathBuf {
    shared_dir.join(DataKind::QuoteCellLive.folder())
}

pub fn live_quote_cell_day_dir(shared_dir: &Path, date: &str) -> PathBuf {
    live_quote_cell_root(shared_dir).join(date)
}

pub fn live_quote_cell_feed_path(shared_dir: &Path, date: &str, key_name: &str) -> PathBuf {
    live_quote_cell_day_dir(shared_dir, date).join(format!("{key_name}.{FEED_EXTENSION}"))
}

pub fn live_quote_cell_current_path(shared_dir: &Path, date: &str, key_name: &str) -> PathBuf {
    live_quote_cell_day_dir(shared_dir, date).join(key_name).join(QUOTE_CELL_CURRENT_FILE)
}

pub const fn closed_quote_file_name(period: ClosedMinutePeriod) -> &'static str {
    match period {
        ClosedMinutePeriod::M1 => "1m.quote.bin",
        ClosedMinutePeriod::M3 => "3m.quote.bin",
        ClosedMinutePeriod::M5 => "5m.quote.bin",
        ClosedMinutePeriod::M10 => "10m.quote.bin",
        ClosedMinutePeriod::M15 => "15m.quote.bin",
        ClosedMinutePeriod::M30 => "30m.quote.bin",
        ClosedMinutePeriod::M60 => "60m.quote.bin",
    }
}

pub fn closed_quote_path(shared_dir: &Path, date: &str, period: ClosedMinutePeriod) -> PathBuf {
    closed_day_dir(shared_dir, date).join(closed_quote_file_name(period))
}

pub struct LiveQuoteCellWriter {
    feed_path: PathBuf,
    current_path: PathBuf,
    date: String,
    key_name: String,
    as_of: i64,
    feed: Option<FeedWriter>,
}

impl LiveQuoteCellWriter {
    pub fn open(dir: &Path, date: &str, key_name: &str, as_of: i64) -> io::Result<LiveQuoteCellWriter> {
        let day_dir = live_quote_cell_day_dir(dir, date);
        fs::create_dir_all(&day_dir)?;
        Ok(LiveQuoteCellWriter {
            feed_path: live_quote_cell_feed_path(dir, date, key_name),
            current_path: live_quote_cell_current_path(dir, date, key_name),
            date: date.to_owned(),
            key_name: key_name.to_owned(),
            as_of,
            feed: None,
        })
    }

    fn header(&self, as_of: i64) -> Header {
        Header {
            format_version: FORMAT_VERSION,
            kind: DataKind::QuoteCellLive,
            observation_date: self.date.clone(),
            as_of,
            written_at: as_of,
            sources: vec![SourceKey { key_name: self.key_name.clone(), broker: Broker::Kiwoom }],
        }
    }

    pub fn append_cell(&mut self, code: &str, minute: u16, close_sec: u32, cell: QuoteCell) -> io::Result<()> {
        if self.feed.is_none() {
            self.feed = Some(FeedWriter::open_at(&self.feed_path, self.header(self.as_of))?);
        }
        let line = QuoteCellFeedLine::new(code.to_owned(), minute, close_sec, cell);
        self.feed.as_mut().expect("방금 연 호가 셀 피드").append(&line)
    }

    pub fn append_cells(&mut self, lines: &[QuoteCellFeedLine]) -> io::Result<()> {
        if lines.is_empty() {
            return Ok(());
        }
        if self.feed.is_none() {
            self.feed = Some(FeedWriter::open_at(&self.feed_path, self.header(self.as_of))?);
        }
        self.feed.as_mut().expect("방금 연 호가 셀 피드").append_batch(lines)
    }

    pub fn write_current(&mut self, current: &CurrentQuoteCells, as_of: i64) -> io::Result<()> {
        write_snapshot_at(self.current_path.clone(), self.header(as_of), current)?;
        Ok(())
    }

    pub fn sync(&self) -> io::Result<()> {
        if let Some(feed) = &self.feed {
            feed.sync()?;
        }
        Ok(())
    }
}

pub fn read_live_quote_cell_feed(path: &Path) -> io::Result<Vec<QuoteCellFeedLine>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let complete = complete_jsonl_prefix(&bytes);
    let mut header_checked = false;
    let mut warned = false;
    let mut lines = Vec::new();
    for raw_line in complete.split(|b| *b == b'\n') {
        if raw_line.is_empty() {
            continue;
        }
        if !header_checked {
            header_checked = true;
            match serde_json::from_slice::<Header>(raw_line) {
                Ok(header) if header.format_version == FORMAT_VERSION && header.kind == DataKind::QuoteCellLive => {}
                _ => {
                    tracing::warn!(path = %path.display(), "지원하지 않는 머리의 장중 호가 셀 피드를 건너뜁니다");
                    return Ok(Vec::new());
                }
            }
            continue;
        }
        match serde_json::from_slice::<QuoteCellFeedLine>(raw_line) {
            Ok(entry) => lines.push(entry),
            Err(_) => {
                if !warned {
                    tracing::warn!(path = %path.display(), "깨진 장중 호가 셀 줄을 건너뜁니다");
                    warned = true;
                }
            }
        }
    }
    Ok(lines)
}

pub fn read_live_quote_cell_current_envelope(path: &Path) -> io::Result<Option<Envelope<CurrentQuoteCells>>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let Ok(envelope) = serde_json::from_slice::<Envelope<CurrentQuoteCells>>(&bytes) else {
        tracing::warn!(path = %path.display(), "깨진 장중 호가 셀 진행 파일을 건너뜁니다");
        return Ok(None);
    };
    if envelope.header.format_version != FORMAT_VERSION || envelope.header.kind != DataKind::QuoteCellLive {
        tracing::warn!(path = %path.display(), "지원하지 않는 머리의 장중 호가 셀 진행 파일을 건너뜁니다");
        return Ok(None);
    }
    Ok(Some(envelope))
}

pub fn read_live_quote_cell_current(path: &Path) -> io::Result<Option<CurrentQuoteCells>> {
    Ok(read_live_quote_cell_current_envelope(path)?.map(|envelope| envelope.body))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuoteColumnGroup {
    Peaks,
    Totals,
    All,
}

impl QuoteColumnGroup {
    const fn wants_peaks(self) -> bool {
        matches!(self, QuoteColumnGroup::Peaks | QuoteColumnGroup::All)
    }

    const fn wants_totals(self) -> bool {
        matches!(self, QuoteColumnGroup::Totals | QuoteColumnGroup::All)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeakColumns {
    pub ask_price_won: Vec<u32>,
    pub ask_qty: Vec<u32>,
    pub bid_price_won: Vec<u32>,
    pub bid_qty: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TotalColumns {
    pub tot_ask: Vec<u32>,
    pub tot_bid: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClosedDayQuotes {
    pub date: KstDate,
    pub period: ClosedMinutePeriod,
    pub column_mask: u16,
    pub written_at: i64,
    pub symbols: Vec<String>,
    pub offsets: Vec<u32>,
    pub minutes: Vec<u16>,
    pub peaks: Option<PeakColumns>,
    pub totals: Option<TotalColumns>,
}

impl ClosedDayQuotes {
    pub fn stock_index(&self, symbol: &str) -> Option<usize> {
        self.symbols.binary_search_by(|existing| existing.as_str().cmp(symbol)).ok()
    }

    pub fn range(&self, stock: usize) -> Range<usize> {
        self.offsets[stock] as usize..self.offsets[stock + 1] as usize
    }

    pub fn bar_count(&self) -> usize {
        self.minutes.len()
    }

    pub fn cell_at(&self, index: usize) -> QuoteCell {
        let (ask_price_won, ask_qty, bid_price_won, bid_qty) = match &self.peaks {
            Some(peaks) => (
                peaks.ask_price_won[index],
                peaks.ask_qty[index],
                peaks.bid_price_won[index],
                peaks.bid_qty[index],
            ),
            None => (0, 0, 0, 0),
        };
        let (tot_ask, tot_bid) = match &self.totals {
            Some(totals) => (totals.tot_ask[index], totals.tot_bid[index]),
            None => (0, 0),
        };
        QuoteCell {
            ask_price_won,
            ask_qty,
            bid_price_won,
            bid_qty,
            tot_ask,
            tot_bid,
        }
    }

    pub fn stock_cells(&self, symbol: &str) -> impl Iterator<Item = (u16, QuoteCell)> + '_ {
        let range = self.stock_index(symbol).map_or(0..0, |stock| self.range(stock));
        range.map(|index| (self.minutes[index], self.cell_at(index)))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClosedQuotePeriodDays {
    pub period: ClosedMinutePeriod,
    pub days: Vec<ClosedDayQuotes>,
    pub skipped_corrupt: usize,
}

pub fn encode_quote_day(day: &ClosedDayQuotes) -> Vec<u8> {
    let stock_count = u32::try_from(day.symbols.len()).expect("종목 수가 u32 범위를 넘지 않는다");
    let bar_count = u32::try_from(day.minutes.len()).expect("봉 수가 u32 범위를 넘지 않는다");
    assert_eq!(day.offsets.len(), day.symbols.len() + 1);
    let expected_mask = (if day.peaks.is_some() { PEAK_COLUMNS_MASK } else { 0 })
        | (if day.totals.is_some() { TOTAL_COLUMNS_MASK } else { 0 });
    assert_eq!(day.column_mask, expected_mask);
    if let Some(peaks) = &day.peaks {
        assert_eq!(peaks.ask_price_won.len(), day.minutes.len());
        assert_eq!(peaks.ask_qty.len(), day.minutes.len());
        assert_eq!(peaks.bid_price_won.len(), day.minutes.len());
        assert_eq!(peaks.bid_qty.len(), day.minutes.len());
    }
    if let Some(totals) = &day.totals {
        assert_eq!(totals.tot_ask.len(), day.minutes.len());
        assert_eq!(totals.tot_bid.len(), day.minutes.len());
    }

    let symbol_bytes: usize = day.symbols.iter().map(|symbol| 1 + symbol.len()).sum();
    let column_count = day.column_mask.count_ones() as usize;
    let total_bytes = HEADER_LEN
        + symbol_bytes
        + day.offsets.len() * 4
        + day.minutes.len() * 2
        + day.minutes.len() * column_count * 4;

    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&CLOSED_QUOTE_FORMAT_VERSION.to_le_bytes());
    out.extend_from_slice(&date_to_u32(day.date).to_le_bytes());
    out.extend_from_slice(&day.period.minutes().to_le_bytes());
    out.extend_from_slice(&day.column_mask.to_le_bytes());
    out.extend_from_slice(&stock_count.to_le_bytes());
    out.extend_from_slice(&bar_count.to_le_bytes());
    out.extend_from_slice(&day.written_at.to_le_bytes());

    for symbol in &day.symbols {
        let len = u8::try_from(symbol.len()).expect("종목 코드 길이가 255바이트를 넘지 않는다");
        assert!(len > 0);
        out.push(len);
        out.extend_from_slice(symbol.as_bytes());
    }
    for &offset in &day.offsets {
        out.extend_from_slice(&offset.to_le_bytes());
    }
    for &minute in &day.minutes {
        out.extend_from_slice(&minute.to_le_bytes());
    }
    if let Some(peaks) = &day.peaks {
        write_u32_slice(&mut out, &peaks.ask_price_won);
        write_u32_slice(&mut out, &peaks.ask_qty);
        write_u32_slice(&mut out, &peaks.bid_price_won);
        write_u32_slice(&mut out, &peaks.bid_qty);
    }
    if let Some(totals) = &day.totals {
        write_u32_slice(&mut out, &totals.tot_ask);
        write_u32_slice(&mut out, &totals.tot_bid);
    }
    out
}

pub fn decode_quote_day(bytes: &[u8]) -> io::Result<ClosedDayQuotes> {
    decode_quote_day_columns(bytes, QuoteColumnGroup::All)
}

pub fn decode_quote_day_columns(bytes: &[u8], group: QuoteColumnGroup) -> io::Result<ClosedDayQuotes> {
    if bytes.len() < HEADER_LEN {
        return Err(invalid_data("닫힌 호가 셀 머리가 짧습니다"));
    }
    let header = parse_header(&bytes[..HEADER_LEN], bytes.len())?;
    let meta_end = bytes
        .len()
        .checked_sub(header.columns_bytes)
        .ok_or_else(|| invalid_data("닫힌 호가 셀 파일이 잘렸습니다"))?;
    let (symbols, offsets, minutes) = parse_metadata(&bytes[HEADER_LEN..meta_end], &header)?;
    let column_bytes = &bytes[meta_end..];

    let peaks = if group.wants_peaks() && (header.column_mask & PEAK_COLUMNS_MASK) == PEAK_COLUMNS_MASK {
        let peaks = PeakColumns {
            ask_price_won: read_column_from_slice(column_bytes, header.column_mask, BIT_ASK_PRICE_WON, header.bar_count)?,
            ask_qty: read_column_from_slice(column_bytes, header.column_mask, BIT_ASK_QTY, header.bar_count)?,
            bid_price_won: read_column_from_slice(column_bytes, header.column_mask, BIT_BID_PRICE_WON, header.bar_count)?,
            bid_qty: read_column_from_slice(column_bytes, header.column_mask, BIT_BID_QTY, header.bar_count)?,
        };
        validate_peak_columns(&peaks)?;
        Some(peaks)
    } else {
        None
    };

    let totals = if group.wants_totals() && (header.column_mask & TOTAL_COLUMNS_MASK) == TOTAL_COLUMNS_MASK {
        Some(TotalColumns {
            tot_ask: read_column_from_slice(column_bytes, header.column_mask, BIT_TOT_ASK, header.bar_count)?,
            tot_bid: read_column_from_slice(column_bytes, header.column_mask, BIT_TOT_BID, header.bar_count)?,
        })
    } else {
        None
    };

    Ok(ClosedDayQuotes {
        date: header.date,
        period: header.period,
        column_mask: header.column_mask,
        written_at: header.written_at,
        symbols,
        offsets,
        minutes,
        peaks,
        totals,
    })
}

pub fn read_closed_quote_day_columns(
    shared_dir: &Path,
    date: KstDate,
    period: ClosedMinutePeriod,
    group: QuoteColumnGroup,
) -> io::Result<Option<ClosedDayQuotes>> {
    let path = closed_quote_path(shared_dir, &date.yyyymmdd(), period);
    let mut file = match File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let file_len = usize::try_from(file.metadata()?.len()).map_err(|_| invalid_data("닫힌 호가 셀 파일 크기가 넘칩니다"))?;
    if file_len < HEADER_LEN {
        return Err(invalid_data("닫힌 호가 셀 머리가 짧습니다"));
    }
    let mut header_bytes = [0u8; HEADER_LEN];
    file.read_exact(&mut header_bytes)?;
    let header = parse_header(&header_bytes, file_len)?;

    let meta_end = file_len
        .checked_sub(header.columns_bytes)
        .ok_or_else(|| invalid_data("닫힌 호가 셀 파일이 잘렸습니다"))?;
    let meta_len = meta_end
        .checked_sub(HEADER_LEN)
        .ok_or_else(|| invalid_data("닫힌 호가 셀 파일이 잘렸습니다"))?;
    let fixed_meta = header
        .offsets_bytes
        .checked_add(header.minutes_bytes)
        .ok_or_else(|| invalid_data("닫힌 호가 셀 크기가 넘칩니다"))?;
    let symbol_bytes_len = meta_len
        .checked_sub(fixed_meta)
        .ok_or_else(|| invalid_data("닫힌 호가 셀 파일이 잘렸습니다"))?;
    if symbol_bytes_len > header.stock_count.saturating_mul(usize::from(u8::MAX) + 1) {
        return Err(invalid_data("닫힌 호가 셀 파일 길이가 맞지 않습니다"));
    }

    let mut meta_bytes = vec![0u8; meta_len];
    file.read_exact(&mut meta_bytes)?;
    let (symbols, offsets, minutes) = parse_metadata(&meta_bytes, &header)?;

    let columns_start = u64::try_from(meta_end).map_err(|_| invalid_data("닫힌 호가 셀 오프셋이 넘칩니다"))?;
    let peaks = if group.wants_peaks() && (header.column_mask & PEAK_COLUMNS_MASK) == PEAK_COLUMNS_MASK {
        let peaks = PeakColumns {
            ask_price_won: read_column_from_file(&mut file, columns_start, header.column_mask, BIT_ASK_PRICE_WON, header.bar_count)?,
            ask_qty: read_column_from_file(&mut file, columns_start, header.column_mask, BIT_ASK_QTY, header.bar_count)?,
            bid_price_won: read_column_from_file(&mut file, columns_start, header.column_mask, BIT_BID_PRICE_WON, header.bar_count)?,
            bid_qty: read_column_from_file(&mut file, columns_start, header.column_mask, BIT_BID_QTY, header.bar_count)?,
        };
        validate_peak_columns(&peaks)?;
        Some(peaks)
    } else {
        None
    };

    let totals = if group.wants_totals() && (header.column_mask & TOTAL_COLUMNS_MASK) == TOTAL_COLUMNS_MASK {
        Some(TotalColumns {
            tot_ask: read_column_from_file(&mut file, columns_start, header.column_mask, BIT_TOT_ASK, header.bar_count)?,
            tot_bid: read_column_from_file(&mut file, columns_start, header.column_mask, BIT_TOT_BID, header.bar_count)?,
        })
    } else {
        None
    };

    if header.date != date || header.period != period {
        return Err(invalid_data("닫힌 호가 셀 파일의 날짜 또는 주기가 경로와 다릅니다"));
    }

    Ok(Some(ClosedDayQuotes {
        date: header.date,
        period: header.period,
        column_mask: header.column_mask,
        written_at: header.written_at,
        symbols,
        offsets,
        minutes,
        peaks,
        totals,
    }))
}

pub fn read_closed_quote_day(shared_dir: &Path, date: KstDate, period: ClosedMinutePeriod) -> io::Result<Option<ClosedDayQuotes>> {
    read_closed_quote_day_columns(shared_dir, date, period, QuoteColumnGroup::All)
}

pub fn available_closed_quote_days(shared_dir: &Path, period: ClosedMinutePeriod) -> io::Result<Vec<KstDate>> {
    let root = closed_root(shared_dir);
    let entries = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let file_name = closed_quote_file_name(period);
    let mut days = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name_os = entry.file_name();
        let Some(name) = name_os.to_str() else { continue };
        let Some(day) = KstDate::parse_yyyymmdd(name) else { continue };
        if entry.path().join(file_name).is_file() {
            days.push(day);
        }
    }
    days.sort();
    Ok(days)
}

pub fn read_closed_quote_day_stamp(shared_dir: &Path, date: KstDate, period: ClosedMinutePeriod) -> io::Result<Option<ClosedDayStamp>> {
    let path = closed_quote_path(shared_dir, &date.yyyymmdd(), period);
    let mut file = match File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let file_len = usize::try_from(file.metadata()?.len()).map_err(|_| invalid_data("닫힌 호가 셀 파일 크기가 넘칩니다"))?;
    if file_len < HEADER_LEN {
        return Err(invalid_data("닫힌 호가 셀 머리가 짧습니다"));
    }
    let mut header_bytes = [0u8; HEADER_LEN];
    file.read_exact(&mut header_bytes)?;
    let header = parse_header(&header_bytes, file_len)?;
    if header.date != date || header.period != period {
        return Err(invalid_data("닫힌 호가 셀 파일의 날짜 또는 주기가 경로와 다릅니다"));
    }
    Ok(Some(ClosedDayStamp {
        date: header.date,
        written_at: header.written_at,
        stock_count: u32::try_from(header.stock_count).unwrap_or(u32::MAX),
        bar_count: u32::try_from(header.bar_count).unwrap_or(u32::MAX),
    }))
}

pub fn quote_period_stamps_before(shared_dir: &Path, period: ClosedMinutePeriod, before: KstDate) -> io::Result<Vec<ClosedDayStamp>> {
    let mut dates = available_closed_quote_days(shared_dir, period)?;
    dates.retain(|day| *day < before);
    let retain = period.retain_days();
    if dates.len() > retain {
        dates = dates.split_off(dates.len() - retain);
    }
    let mut stamps = Vec::with_capacity(dates.len());
    for date in dates {
        if let Ok(Some(stamp)) = read_closed_quote_day_stamp(shared_dir, date, period) {
            stamps.push(stamp);
        }
    }
    Ok(stamps)
}

pub fn read_closed_quote_period(
    shared_dir: &Path,
    period: ClosedMinutePeriod,
    group: QuoteColumnGroup,
) -> io::Result<ClosedQuotePeriodDays> {
    read_closed_quote_period_filtered(shared_dir, period, None, group)
}

pub fn read_closed_quote_period_before(
    shared_dir: &Path,
    period: ClosedMinutePeriod,
    before: KstDate,
    group: QuoteColumnGroup,
) -> io::Result<ClosedQuotePeriodDays> {
    read_closed_quote_period_filtered(shared_dir, period, Some(before), group)
}

fn read_closed_quote_period_filtered(
    shared_dir: &Path,
    period: ClosedMinutePeriod,
    before: Option<KstDate>,
    group: QuoteColumnGroup,
) -> io::Result<ClosedQuotePeriodDays> {
    let mut dates = available_closed_quote_days(shared_dir, period)?;
    if let Some(limit) = before {
        dates.retain(|day| *day < limit);
    }
    let retain = period.retain_days();
    if dates.len() > retain {
        dates = dates.split_off(dates.len() - retain);
    }
    let mut days = Vec::with_capacity(dates.len());
    let mut skipped_corrupt = 0usize;
    for date in dates {
        match read_closed_quote_day_columns(shared_dir, date, period, group) {
            Ok(Some(day)) => days.push(day),
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(%error, date = %date.yyyymmdd(), period = period.file_stem(), "깨진 닫힌 호가 셀 파일을 건너뜁니다");
                skipped_corrupt += 1;
            }
        }
    }
    Ok(ClosedQuotePeriodDays { period, days, skipped_corrupt })
}

pub fn aggregate_quote_day(
    date: KstDate,
    period: ClosedMinutePeriod,
    cells: &BTreeMap<String, BTreeMap<u16, QuoteCell>>,
    written_at: i64,
) -> ClosedDayQuotes {
    let mut symbols = Vec::new();
    let mut offsets = vec![0u32];
    let mut minutes = Vec::new();
    let mut ask_price_won = Vec::new();
    let mut ask_qty = Vec::new();
    let mut bid_price_won = Vec::new();
    let mut bid_qty = Vec::new();
    let mut tot_ask = Vec::new();
    let mut tot_bid = Vec::new();

    for (symbol, minute_cells) in cells {
        if symbol.is_empty() || symbol.len() > usize::from(u8::MAX) {
            continue;
        }
        let stock_cells = aggregate_quote_cells(period, minute_cells);
        if stock_cells.is_empty() {
            continue;
        }
        symbols.push(symbol.clone());
        for (bucket, cell) in stock_cells {
            minutes.push(bucket);
            ask_price_won.push(cell.ask_price_won);
            ask_qty.push(cell.ask_qty);
            bid_price_won.push(cell.bid_price_won);
            bid_qty.push(cell.bid_qty);
            tot_ask.push(cell.tot_ask);
            tot_bid.push(cell.tot_bid);
        }
        offsets.push(u32::try_from(minutes.len()).expect("봉 수가 u32 범위를 넘지 않는다"));
    }

    ClosedDayQuotes {
        date,
        period,
        column_mask: ALL_COLUMNS_MASK,
        written_at,
        symbols,
        offsets,
        minutes,
        peaks: Some(PeakColumns { ask_price_won, ask_qty, bid_price_won, bid_qty }),
        totals: Some(TotalColumns { tot_ask, tot_bid }),
    }
}

struct ParsedHeader {
    date: KstDate,
    period: ClosedMinutePeriod,
    column_mask: u16,
    stock_count: usize,
    bar_count: usize,
    written_at: i64,
    offsets_count: usize,
    offsets_bytes: usize,
    minutes_bytes: usize,
    columns_bytes: usize,
}

fn parse_header(header_bytes: &[u8], total_len: usize) -> io::Result<ParsedHeader> {
    if header_bytes[0..4] != MAGIC {
        return Err(invalid_data("닫힌 호가 셀 매직이 다릅니다"));
    }
    let format_version = read_u32(header_bytes, 4);
    if format_version != CLOSED_QUOTE_FORMAT_VERSION {
        return Err(invalid_data("모르는 닫힌 호가 셀 형식 버전입니다"));
    }
    let date = date_from_u32(read_u32(header_bytes, 8)).ok_or_else(|| invalid_data("닫힌 호가 셀 날짜가 올바르지 않습니다"))?;
    let period = ClosedMinutePeriod::from_minutes(read_u16(header_bytes, 12))
        .ok_or_else(|| invalid_data("닫힌 호가 셀 주기가 올바르지 않습니다"))?;
    let column_mask = read_u16(header_bytes, 14);
    let stock_count = read_u32(header_bytes, 16) as usize;
    let bar_count = read_u32(header_bytes, 20) as usize;
    let written_at = read_i64(header_bytes, 24);

    let offsets_count = stock_count.checked_add(1).ok_or_else(|| invalid_data("종목 수가 넘칩니다"))?;
    let offsets_bytes = offsets_count.checked_mul(4).ok_or_else(|| invalid_data("오프셋 크기가 넘칩니다"))?;
    let minutes_bytes = bar_count.checked_mul(2).ok_or_else(|| invalid_data("분 시각 크기가 넘칩니다"))?;
    let column_bytes = bar_count.checked_mul(4).ok_or_else(|| invalid_data("열 크기가 넘칩니다"))?;
    let columns_bytes = column_bytes
        .checked_mul(column_mask.count_ones() as usize)
        .ok_or_else(|| invalid_data("전체 열 크기가 넘칩니다"))?;
    let min_symbol_bytes = stock_count.checked_mul(2).ok_or_else(|| invalid_data("종목 표 크기가 넘칩니다"))?;
    let min_total = HEADER_LEN
        .checked_add(min_symbol_bytes)
        .and_then(|total| total.checked_add(offsets_bytes))
        .and_then(|total| total.checked_add(minutes_bytes))
        .and_then(|total| total.checked_add(columns_bytes))
        .ok_or_else(|| invalid_data("닫힌 호가 셀 크기가 넘칩니다"))?;
    if total_len < min_total {
        return Err(invalid_data("닫힌 호가 셀 파일이 잘렸습니다"));
    }

    Ok(ParsedHeader {
        date,
        period,
        column_mask,
        stock_count,
        bar_count,
        written_at,
        offsets_count,
        offsets_bytes,
        minutes_bytes,
        columns_bytes,
    })
}

fn parse_metadata(meta_bytes: &[u8], header: &ParsedHeader) -> io::Result<(Vec<String>, Vec<u32>, Vec<u16>)> {
    let mut cursor = 0usize;
    let mut symbols = Vec::with_capacity(header.stock_count);
    for _ in 0..header.stock_count {
        if cursor >= meta_bytes.len() {
            return Err(invalid_data("종목 표가 잘렸습니다"));
        }
        let len = usize::from(meta_bytes[cursor]);
        cursor += 1;
        if len == 0 || meta_bytes.len() - cursor < len {
            return Err(invalid_data("종목 코드 길이가 올바르지 않습니다"));
        }
        let symbol = std::str::from_utf8(&meta_bytes[cursor..cursor + len])
            .map_err(|_| invalid_data("종목 코드가 UTF-8이 아닙니다"))?;
        if symbols.last().is_some_and(|prev: &String| prev.as_str() >= symbol) {
            return Err(invalid_data("종목 표가 오름차순이 아니거나 중복입니다"));
        }
        symbols.push(symbol.to_owned());
        cursor += len;
    }

    let expected_remaining = header
        .offsets_bytes
        .checked_add(header.minutes_bytes)
        .ok_or_else(|| invalid_data("나머지 크기가 넘칩니다"))?;
    if meta_bytes.len() - cursor != expected_remaining {
        return Err(invalid_data("닫힌 호가 셀 파일 길이가 맞지 않습니다"));
    }

    let offsets = read_u32_vec(meta_bytes, &mut cursor, header.offsets_count);
    if offsets[0] != 0 || offsets[header.stock_count] as usize != header.bar_count {
        return Err(invalid_data("오프셋 경계가 맞지 않습니다"));
    }
    if offsets.windows(2).any(|pair| pair[0] > pair[1]) {
        return Err(invalid_data("오프셋이 단조 증가하지 않습니다"));
    }

    let minutes = read_u16_vec(meta_bytes, &mut cursor, header.bar_count);
    let step = header.period.minutes();
    for stock in 0..header.stock_count {
        let start = offsets[stock] as usize;
        let end = offsets[stock + 1] as usize;
        let mut previous: Option<u16> = None;
        for &minute in &minutes[start..end] {
            if minute >= MINUTES_PER_DAY || !minute.is_multiple_of(step) {
                return Err(invalid_data("닫힌 호가 셀 시각이 주기에 맞지 않습니다"));
            }
            if previous.is_some_and(|prev| prev >= minute) {
                return Err(invalid_data("닫힌 호가 셀 시각이 오름차순이 아닙니다"));
            }
            previous = Some(minute);
        }
    }

    Ok((symbols, offsets, minutes))
}

fn validate_peak_columns(peaks: &PeakColumns) -> io::Result<()> {
    for index in 0..peaks.ask_price_won.len() {
        let ask_valid = (peaks.ask_price_won[index] == 0) == (peaks.ask_qty[index] == 0);
        let bid_valid = (peaks.bid_price_won[index] == 0) == (peaks.bid_qty[index] == 0);
        if !ask_valid || !bid_valid {
            return Err(invalid_data("닫힌 호가 셀 피크 쌍이 올바르지 않습니다"));
        }
    }
    Ok(())
}

fn column_index_for_bit(column_mask: u16, bit: u32) -> usize {
    let lower_mask = (1u16 << bit) - 1;
    (column_mask & lower_mask).count_ones() as usize
}

fn read_column_from_slice(column_bytes: &[u8], column_mask: u16, bit: u32, bar_count: usize) -> io::Result<Vec<u32>> {
    let col_index = column_index_for_bit(column_mask, bit);
    let col_len = bar_count.checked_mul(4).ok_or_else(|| invalid_data("열 크기가 넘칩니다"))?;
    let start = col_index.checked_mul(col_len).ok_or_else(|| invalid_data("열 오프셋이 넘칩니다"))?;
    let end = start.checked_add(col_len).ok_or_else(|| invalid_data("열 끝 오프셋이 넘칩니다"))?;
    if end > column_bytes.len() {
        return Err(invalid_data("닫힌 호가 셀 열 범위가 잘렸습니다"));
    }
    let mut cursor = start;
    Ok(read_u32_vec(column_bytes, &mut cursor, bar_count))
}

fn read_column_from_file(
    file: &mut File,
    columns_start: u64,
    column_mask: u16,
    bit: u32,
    bar_count: usize,
) -> io::Result<Vec<u32>> {
    let col_index = column_index_for_bit(column_mask, bit) as u64;
    let col_len = (bar_count as u64).checked_mul(4).ok_or_else(|| invalid_data("열 크기가 넘칩니다"))?;
    let offset = col_index
        .checked_mul(col_len)
        .and_then(|rel| columns_start.checked_add(rel))
        .ok_or_else(|| invalid_data("열 오프셋이 넘칩니다"))?;
    file.seek(SeekFrom::Start(offset))?;
    let byte_len = bar_count.checked_mul(4).ok_or_else(|| invalid_data("열 크기가 넘칩니다"))?;
    let mut buf = vec![0u8; byte_len];
    file.read_exact(&mut buf)?;
    let mut cursor = 0usize;
    Ok(read_u32_vec(&buf, &mut cursor, bar_count))
}

fn write_u32_slice(out: &mut Vec<u8>, values: &[u32]) {
    for &value in values {
        out.extend_from_slice(&value.to_le_bytes());
    }
}

fn date_to_u32(date: KstDate) -> u32 {
    (date.year() as u32) * 10_000 + u32::from(date.month()) * 100 + u32::from(date.day())
}

fn date_from_u32(raw: u32) -> Option<KstDate> {
    let year = i32::try_from(raw / 10_000).ok()?;
    let month = u8::try_from((raw / 100) % 100).ok()?;
    let day = u8::try_from(raw % 100).ok()?;
    if !(1000..=9999).contains(&year) {
        return None;
    }
    KstDate::new(year, month, day)
}

fn invalid_data(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn read_u16(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().expect("2바이트 길이 확인됨"))
}

fn read_u32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().expect("4바이트 길이 확인됨"))
}

fn read_i64(bytes: &[u8], offset: usize) -> i64 {
    i64::from_le_bytes(bytes[offset..offset + 8].try_into().expect("8바이트 길이 확인됨"))
}

fn read_u16_vec(bytes: &[u8], cursor: &mut usize, count: usize) -> Vec<u16> {
    let mut values = Vec::with_capacity(count);
    for _ in 0..count {
        values.push(read_u16(bytes, *cursor));
        *cursor += 2;
    }
    values
}

fn read_u32_vec(bytes: &[u8], cursor: &mut usize, count: usize) -> Vec<u32> {
    let mut values = Vec::with_capacity(count);
    for _ in 0..count {
        values.push(read_u32(bytes, *cursor));
        *cursor += 4;
    }
    values
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::io::Write;

    use domain::KstTime;

    use super::*;
    use crate::clock::kst;
    use crate::quote_minutes::{QuoteDepthSource, bars};
    use crate::shared_data::{
        ClosedQuotes, Ladder, MinuteVenue, QuoteDay, SharedData, VenueQuote, closed_day_dir as quote_closed_day_dir,
        read_closed_quotes_file, write_closed_quotes,
    };

    struct SplitMix64(u64);

    impl SplitMix64 {
        fn new(seed: u64) -> Self {
            Self(seed)
        }

        fn next_u64(&mut self) -> u64 {
            self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = self.0;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            z ^ (z >> 31)
        }

        fn range_usize(&mut self, upper: usize) -> usize {
            (self.next_u64() as usize) % upper
        }

        fn range_i64(&mut self, lo: i64, hi_inclusive: i64) -> i64 {
            let span = (hi_inclusive - lo + 1) as u64;
            lo + (self.next_u64() % span) as i64
        }

        fn chance(&mut self, numerator: u64, denominator: u64) -> bool {
            (self.next_u64() % denominator) < numerator
        }
    }

    fn ladder(asks: &[(i64, i64)], bids: &[(i64, i64)]) -> Ladder {
        Ladder {
            asks: asks.iter().map(|&(p, q)| LevelQty(p, q)).collect(),
            bids: bids.iter().map(|&(p, q)| LevelQty(p, q)).collect(),
        }
    }

    fn krx_quote_minute(
        minute: u16,
        close_sec: u32,
        single_price: bool,
        close: Ladder,
        price_max: Ladder,
    ) -> QuoteMinute {
        QuoteMinute {
            minute,
            close_sec,
            single_price,
            combined: VenueQuote::default(),
            krx: VenueQuote { close, peak: Ladder::default(), price_max },
            nxt: VenueQuote::default(),
        }
    }

    fn cell(ask_price_won: u32, ask_qty: u32, bid_price_won: u32, bid_qty: u32, tot_ask: u32, tot_bid: u32) -> QuoteCell {
        QuoteCell { ask_price_won, ask_qty, bid_price_won, bid_qty, tot_ask, tot_bid }
    }

    fn sample_day(date: KstDate, period: ClosedMinutePeriod) -> ClosedDayQuotes {
        let mut by_symbol: BTreeMap<String, BTreeMap<u16, QuoteCell>> = BTreeMap::new();
        let mut samsung = BTreeMap::new();
        samsung.insert(540, cell(70_100, 1_500, 70_000, 2_200, 15_000, 22_000));
        samsung.insert(541, cell(70_200, 1_500, 69_900, 3_000, 14_000, 25_000));
        samsung.insert(545, cell(70_300, 900, 0, 0, 9_000, 0));
        by_symbol.insert("005930".to_owned(), samsung);

        let mut hynix = BTreeMap::new();
        hynix.insert(540, cell(0, 0, 200_000, 500, 0, 12_000));
        hynix.insert(550, cell(201_000, 800, 200_500, 700, 18_000, 17_000));
        by_symbol.insert("000660".to_owned(), hynix);

        aggregate_quote_day(date, period, &by_symbol, 1_795_400_000)
    }

    fn write_quote_file(shared_dir: &Path, day: &ClosedDayQuotes) -> PathBuf {
        let path = closed_quote_path(shared_dir, &day.date.yyyymmdd(), day.period);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, encode_quote_day(day)).unwrap();
        path
    }

    fn chart_top_level_one(levels: &[(i64, i64)]) -> (u32, u32) {
        let mut indexed: Vec<((i64, i64), usize)> = levels.iter().copied().enumerate().map(|(index, level)| (level, index)).collect();
        indexed.sort_by(|a, b| b.0.1.cmp(&a.0.1).then_with(|| a.1.cmp(&b.1)));
        match indexed.first() {
            Some(&((price, qty), _)) => (u32::try_from(price).unwrap(), u32::try_from(qty).unwrap()),
            None => (0, 0),
        }
    }

    #[test]
    fn data_kind_and_shared_data_report_quote_cell_live_as_on_demand() {
        assert_eq!(DataKind::QuoteCellLive.folder(), "quote-cell-live");
        assert_eq!(serde_json::to_string(&DataKind::QuoteCellLive).unwrap(), "\"quoteCellLive\"");
        assert!(DataKind::ALL.contains(&DataKind::QuoteCellLive));
        assert_eq!(DataKind::ALL.len(), 15);
        let shared = SharedData::new();
        shared.enable(PathBuf::from("/tmp/shared"));
        assert!(!shared.is_ready(DataKind::QuoteCellLive));
        assert_eq!(shared.error_count(DataKind::QuoteCellLive), 0);
        assert_eq!(shared.age_secs(DataKind::QuoteCellLive, KstTime::from_unix(1_795_000_000)), None);
    }

    #[test]
    fn quote_cell_size_normalization_saturation_single_sided_and_krx_isolation() {
        assert_eq!(std::mem::size_of::<QuoteCell>(), 24);
        assert_eq!(QuoteCell::EMPTY, QuoteCell::default());
        assert!(QuoteCell::EMPTY.is_empty());
        assert!(QuoteCell::EMPTY.is_valid());
        assert!(!QuoteCell::EMPTY.has_peak());
        assert!(!QuoteCell::EMPTY.has_totals());

        let half_ask = cell(10_000, 0, 9_900, 50, 100, 200);
        assert!(!half_ask.is_valid());
        let normalized = half_ask.normalized();
        assert!(normalized.is_valid());
        assert_eq!(normalized, cell(0, 0, 9_900, 50, 100, 200));
        assert_eq!(QuoteCell::from_array([10_000, 0, 0, 80, 10, 20]), cell(0, 0, 0, 0, 10, 20));

        let rich = cell(70_100, 2_000, 70_000, 3_000, 50_000, 80_000);
        assert_eq!(rich.ask_won(), 140_200_000);
        assert_eq!(rich.bid_won(), 210_000_000);
        assert_eq!(rich.to_array(), [70_100, 2_000, 70_000, 3_000, 50_000, 80_000]);

        let saturated_minute = krx_quote_minute(
            540,
            32_450,
            false,
            ladder(&[(10_100, 3_000_000_000), (10_200, 3_000_000_000)], &[(9_900, 5_000_000_000)]),
            ladder(
                &[(10_100, 5_000_000_000), (10_200, 6_000_000_000)],
                &[(9_800, 5_000_000_000), (9_900, 6_000_000_000)],
            ),
        );
        let sat_cell = QuoteCell::from_quote_minute(&saturated_minute);
        assert_eq!(sat_cell, cell(10_100, u32::MAX, 9_900, u32::MAX, u32::MAX, u32::MAX));

        let limit_up = krx_quote_minute(
            541,
            32_500,
            false,
            ladder(&[], &[(13_000, 900_000)]),
            ladder(&[], &[(13_000, 900_000)]),
        );
        let limit_up_cell = QuoteCell::from_quote_minute(&limit_up);
        assert_eq!(limit_up_cell, cell(0, 0, 13_000, 900_000, 0, 900_000));
        assert!(!limit_up_cell.has_ask());
        assert!(limit_up_cell.has_bid());
        assert!(limit_up_cell.has_totals());
        assert!(!limit_up_cell.is_empty());

        let limit_down = krx_quote_minute(
            542,
            32_560,
            false,
            ladder(&[(7_000, 800_000)], &[]),
            ladder(&[(7_000, 800_000)], &[]),
        );
        let limit_down_cell = QuoteCell::from_quote_minute(&limit_down);
        assert_eq!(limit_down_cell, cell(7_000, 800_000, 0, 0, 800_000, 0));
        assert!(limit_down_cell.has_ask());
        assert!(!limit_down_cell.has_bid());
        assert!(limit_down_cell.has_totals());

        let non_krx_only = QuoteMinute {
            minute: 543,
            close_sec: 32_600,
            single_price: false,
            combined: VenueQuote {
                close: ladder(&[(10_100, 999)], &[(9_900, 888)]),
                peak: Ladder::default(),
                price_max: ladder(&[(10_100, 999)], &[(9_900, 888)]),
            },
            krx: VenueQuote::default(),
            nxt: VenueQuote {
                close: ladder(&[(10_100, 777)], &[(9_900, 666)]),
                peak: Ladder::default(),
                price_max: ladder(&[(10_100, 777)], &[(9_900, 666)]),
            },
        };
        assert_eq!(QuoteCell::from_quote_minute(&non_krx_only), QuoteCell::EMPTY);

        let single_price_minute = krx_quote_minute(
            920,
            55_250,
            true,
            ladder(&[(10_100, 500)], &[(9_900, 600)]),
            ladder(&[(10_100, 500)], &[(9_900, 600)]),
        );
        assert_eq!(QuoteCell::from_quote_minute(&single_price_minute), QuoteCell::EMPTY);
    }

    #[test]
    fn fold_quote_cell_satisfies_product_monoid_laws_and_tie_breaks() {
        let samples = [
            QuoteCell::EMPTY,
            cell(10_100, 500, 9_900, 400, 1_000, 2_000),
            cell(10_200, 500, 9_800, 400, 3_000, 4_000),
            cell(10_050, 500, 9_950, 400, 0, 5_000),
            cell(10_300, 900, 9_700, 800, 6_000, 0),
            cell(0, 0, 0, 0, 7_000, 8_000),
            cell(10_400, 100, 0, 0, 0, 0),
        ];

        for &a in &samples {
            assert_eq!(fold_quote_cell(QuoteCell::EMPTY, a), a.normalized());
            assert_eq!(fold_quote_cell(a, QuoteCell::EMPTY), a.normalized());
            assert_eq!(a.fold(a), a.normalized());
            for &b in &samples {
                for &c in &samples {
                    assert_eq!(
                        fold_quote_cell(fold_quote_cell(a, b), c),
                        fold_quote_cell(a, fold_quote_cell(b, c)),
                    );
                }
            }
        }

        let ask_tie = fold_quote_cell(
            cell(10_200, 500, 9_800, 400, 100, 200),
            cell(10_100, 500, 9_900, 400, 300, 400),
        );
        assert_eq!(ask_tie, cell(10_100, 500, 9_900, 400, 300, 400));

        let reverse_order = fold_quote_cell(
            cell(10_100, 500, 9_900, 400, 300, 400),
            cell(10_200, 500, 9_800, 400, 100, 200),
        );
        assert_eq!(reverse_order, cell(10_100, 500, 9_900, 400, 100, 200));

        let preserve_totals_when_next_empty_totals = fold_quote_cell(
            cell(10_100, 500, 9_900, 400, 300, 400),
            QuoteCell::EMPTY,
        );
        assert_eq!(preserve_totals_when_next_empty_totals, cell(10_100, 500, 9_900, 400, 300, 400));
    }

    #[test]
    fn merge_minute_quote_cell_matches_quote_minute_merged_with_across_handover_cases() {
        let valid_early = krx_quote_minute(
            541,
            32_470,
            false,
            ladder(&[(10_100, 120)], &[(9_900, 180)]),
            ladder(&[(10_100, 500), (10_200, 300)], &[(9_900, 400), (9_800, 400)]),
        );
        let valid_late = krx_quote_minute(
            541,
            32_510,
            false,
            ladder(&[(10_100, 250)], &[(9_900, 150)]),
            ladder(&[(10_050, 500), (10_200, 450)], &[(9_950, 400), (9_700, 200)]),
        );
        let valid_same_sec = krx_quote_minute(
            541,
            32_470,
            false,
            ladder(&[(10_100, 999)], &[(9_900, 111)]),
            ladder(&[(10_300, 600)], &[(9_850, 700)]),
        );
        let invalid_late_single_price = krx_quote_minute(
            541,
            32_515,
            true,
            ladder(&[(10_100, 9_999)], &[(9_900, 9_999)]),
            Ladder::default(),
        );
        let invalid_early_single_price = krx_quote_minute(
            541,
            32_465,
            true,
            ladder(&[(10_100, 8_888)], &[(9_900, 8_888)]),
            Ladder::default(),
        );
        let invalid_late_empty_close = krx_quote_minute(
            541,
            32_518,
            false,
            Ladder::default(),
            Ladder::default(),
        );

        let pairs = [
            (&valid_early, &valid_late),
            (&valid_late, &valid_early),
            (&valid_early, &valid_same_sec),
            (&valid_same_sec, &valid_early),
            (&valid_early, &invalid_late_single_price),
            (&invalid_late_single_price, &valid_early),
            (&invalid_early_single_price, &valid_late),
            (&valid_late, &invalid_early_single_price),
            (&valid_early, &invalid_late_empty_close),
            (&invalid_late_empty_close, &valid_early),
        ];

        for (first, second) in pairs {
            let expected_minute = first.merged_with(second).unwrap();
            let expected = (expected_minute.close_sec, QuoteCell::from_quote_minute(&expected_minute));
            let (merged_sec, merged_cell) = merge_minute_quote_cell(
                (first.close_sec, QuoteCell::from_quote_minute_for_merge(first)),
                (second.close_sec, QuoteCell::from_quote_minute_for_merge(second)),
            );
            assert_eq!((merged_sec, merged_cell.finalize_merged()), expected);
        }

        let vi_with_pre_peaks = krx_quote_minute(
            541,
            32_485,
            true,
            ladder(&[(10_100, 8_888)], &[(9_900, 8_888)]),
            ladder(&[(10_080, 900)], &[(9_920, 850)]),
        );
        let triples = [
            (&valid_early, &invalid_late_empty_close, &valid_late),
            (&valid_early, &vi_with_pre_peaks, &valid_late),
            (&valid_early, &valid_late, &invalid_late_single_price),
        ];
        for (a, b, c) in triples {
            let expected_minute = a.merged_with(b).unwrap().merged_with(c).unwrap();
            let expected = (expected_minute.close_sec, QuoteCell::from_quote_minute(&expected_minute));
            let ca = (a.close_sec, QuoteCell::from_quote_minute_for_merge(a));
            let cb = (b.close_sec, QuoteCell::from_quote_minute_for_merge(b));
            let cc = (c.close_sec, QuoteCell::from_quote_minute_for_merge(c));
            assert_eq!(
                merge_minute_quote_cell(merge_minute_quote_cell(ca, cb), cc),
                merge_minute_quote_cell(ca, merge_minute_quote_cell(cb, cc)),
            );
            for [x, y, z] in [
                [ca, cb, cc],
                [ca, cc, cb],
                [cb, ca, cc],
                [cb, cc, ca],
                [cc, ca, cb],
                [cc, cb, ca],
            ] {
                let (sec, merged_cell) = merge_minute_quote_cell(merge_minute_quote_cell(x, y), z);
                assert_eq!((sec, merged_cell.finalize_merged()), expected);
            }
        }

        let extracted = extract_day_quote_cells(&[valid_early.clone(), invalid_late_single_price.clone()]);
        assert!(extracted.is_empty());

        let extracted_valid = extract_day_quote_cells(&[valid_late.clone(), valid_early.clone()]);
        let expected_merged = valid_late.merged_with(&valid_early).unwrap();
        assert_eq!(
            extracted_valid.get(&541).copied(),
            Some(QuoteCell::from_quote_minute(&expected_merged)),
        );

        let at_close = krx_quote_minute(
            KRX_REGULAR_CLOSE_MINUTE,
            u32::from(KRX_REGULAR_CLOSE_MINUTE) * 60 + 30,
            false,
            ladder(&[(10_100, 100)], &[(9_900, 200)]),
            ladder(&[(10_100, 100)], &[(9_900, 200)]),
        );
        let after_close = krx_quote_minute(
            SCREENER_QUOTE_MAX_MINUTE,
            u32::from(SCREENER_QUOTE_MAX_MINUTE) * 60 + 30,
            false,
            ladder(&[(10_100, 300)], &[(9_900, 400)]),
            ladder(&[(10_100, 300)], &[(9_900, 400)]),
        );
        let after_close_late = krx_quote_minute(
            959,
            959 * 60 + 30,
            false,
            ladder(&[(10_100, 500)], &[(9_900, 600)]),
            ladder(&[(10_100, 500)], &[(9_900, 600)]),
        );
        assert_eq!(SCREENER_QUOTE_MAX_MINUTE, 931);
        let day_all = extract_day_quote_cells(&[at_close.clone(), after_close.clone(), after_close_late.clone()]);
        assert_eq!(day_all.len(), 3);
        let screener_only = extract_screener_day_quote_cells(&[at_close, after_close, after_close_late]);
        assert_eq!(screener_only.len(), 1);
        assert!(screener_only.contains_key(&KRX_REGULAR_CLOSE_MINUTE));
    }

    #[test]
    fn live_feed_and_current_writer_readers_handle_compact_json_truncation_corruption_and_zero_records() {
        let line = QuoteCellFeedLine::new(
            "005930".to_owned(),
            541,
            32_450,
            cell(70_100, 1_500, 70_000, 2_200, 15_000, 22_000),
        );
        let json = serde_json::to_string(&line).unwrap();
        assert_eq!(json, "{\"s\":\"005930\",\"m\":541,\"c\":32450,\"k\":[70100,1500,70000,2200,15000,22000]}");
        assert_eq!(line.cell(), cell(70_100, 1_500, 70_000, 2_200, 15_000, 22_000));

        let mut current_quotes = CurrentQuotes::default();
        current_quotes.minutes.insert(
            "005930".to_owned(),
            krx_quote_minute(541, 32_500, false, ladder(&[(70_100, 100)], &[(70_000, 200)]), ladder(&[(70_100, 300)], &[(70_000, 400)])),
        );
        current_quotes.minutes.insert(
            "000660".to_owned(),
            krx_quote_minute(541, 32_505, true, ladder(&[(200_000, 999)], &[(199_500, 999)]), Ladder::default()),
        );
        current_quotes.minutes.insert(
            "035420".to_owned(),
            krx_quote_minute(SCREENER_QUOTE_MAX_MINUTE, 57_610, false, ladder(&[(180_000, 50)], &[(179_500, 60)]), ladder(&[(180_000, 50)], &[(179_500, 60)])),
        );

        let current_cells = CurrentQuoteCells::from_current_quotes(&current_quotes);
        assert_eq!(current_cells.cells.len(), 2);
        assert_eq!(current_cells.cells["005930"], CurrentQuoteCellEntry::new(541, 32_500, cell(70_100, 300, 70_000, 400, 100, 200)));
        assert_eq!(current_cells.cells["000660"], CurrentQuoteCellEntry::new(541, 32_505, QuoteCell::EMPTY));
        assert!(!current_cells.cells.contains_key("035420"));

        let current_json = serde_json::to_string(&current_cells).unwrap();
        assert!(current_json.starts_with("{\"cells\":{"));

        let tmp = tempfile::tempdir().unwrap();
        let feed_path = live_quote_cell_feed_path(tmp.path(), "20261203", "collect-01");
        let current_path = live_quote_cell_current_path(tmp.path(), "20261203", "collect-01");
        assert!(read_live_quote_cell_feed(&feed_path).unwrap().is_empty());
        assert_eq!(read_live_quote_cell_current(&current_path).unwrap(), None);

        let mut writer = LiveQuoteCellWriter::open(tmp.path(), "20261203", "collect-01", 1_796_250_000).unwrap();
        writer.sync().unwrap();
        assert!(!feed_path.exists());

        writer.append_cell("005930", 541, 32_450, cell(70_100, 1_500, 70_000, 2_200, 15_000, 22_000)).unwrap();
        writer.append_cell("000660", 541, 32_455, QuoteCell::EMPTY).unwrap();
        writer.write_current(&current_cells, 1_796_250_005).unwrap();
        writer.sync().unwrap();

        let lines = read_live_quote_cell_feed(&feed_path).unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], line);
        assert_eq!(lines[1], QuoteCellFeedLine::new("000660".to_owned(), 541, 32_455, QuoteCell::EMPTY));
        assert_eq!(lines[1].cell(), QuoteCell::EMPTY);
        assert_eq!(read_live_quote_cell_current(&current_path).unwrap(), Some(current_cells.clone()));

        let mut file = fs::OpenOptions::new().append(true).open(&feed_path).unwrap();
        writeln!(file, "{{not valid json").unwrap();
        write!(file, "{{\"s\":\"035420\",\"m\":542").unwrap();
        drop(file);
        let after_corrupt = read_live_quote_cell_feed(&feed_path).unwrap();
        assert_eq!(after_corrupt, lines);

        let bad_header_feed = tmp.path().join("bad_feed.jsonl");
        let bad_header = Header::new(DataKind::Minute, KstDate::new(2026, 12, 3).unwrap(), 1, 1, Vec::new());
        let mut bad_bytes = serde_json::to_vec(&bad_header).unwrap();
        bad_bytes.push(b'\n');
        bad_bytes.extend_from_slice(json.as_bytes());
        bad_bytes.push(b'\n');
        fs::write(&bad_header_feed, bad_bytes).unwrap();
        assert!(read_live_quote_cell_feed(&bad_header_feed).unwrap().is_empty());

        let bad_header_current = tmp.path().join("bad_current.json");
        write_snapshot_at(bad_header_current.clone(), bad_header, &current_cells).unwrap();
        assert_eq!(read_live_quote_cell_current(&bad_header_current).unwrap(), None);

        let corrupt_current = tmp.path().join("corrupt_current.json");
        fs::write(&corrupt_current, b"{truncated").unwrap();
        assert_eq!(read_live_quote_cell_current(&corrupt_current).unwrap(), None);
    }

    #[test]
    fn columnar_vqp1_roundtrip_selective_groups_compat_and_corruption_matrix() {
        let date = KstDate::new(2026, 12, 3).unwrap();
        let day = sample_day(date, ClosedMinutePeriod::M5);
        let encoded = encode_quote_day(&day);

        let decoded_all = decode_quote_day(&encoded).unwrap();
        assert_eq!(decoded_all, day);
        assert_eq!(decoded_all.bar_count(), 4);
        assert_eq!(decoded_all.stock_index("000660"), Some(0));
        assert_eq!(decoded_all.stock_index("005930"), Some(1));
        assert_eq!(decoded_all.stock_index("999999"), None);
        assert_eq!(
            decoded_all.stock_cells("005930").collect::<Vec<_>>(),
            vec![
                (540, cell(70_100, 1_500, 69_900, 3_000, 14_000, 25_000)),
                (545, cell(70_300, 900, 0, 0, 9_000, 0)),
            ],
        );

        let decoded_peaks = decode_quote_day_columns(&encoded, QuoteColumnGroup::Peaks).unwrap();
        assert_eq!(decoded_peaks.peaks, day.peaks);
        assert_eq!(decoded_peaks.totals, None);
        assert_eq!(decoded_peaks.cell_at(2), cell(70_100, 1_500, 69_900, 3_000, 0, 0));

        let decoded_totals = decode_quote_day_columns(&encoded, QuoteColumnGroup::Totals).unwrap();
        assert_eq!(decoded_totals.peaks, None);
        assert_eq!(decoded_totals.totals, day.totals);
        assert_eq!(decoded_totals.cell_at(2), cell(0, 0, 0, 0, 14_000, 25_000));

        let tmp = tempfile::tempdir().unwrap();
        let path = write_quote_file(tmp.path(), &day);
        assert_eq!(read_closed_quote_day(tmp.path(), date, ClosedMinutePeriod::M5).unwrap(), Some(day.clone()));
        assert_eq!(
            read_closed_quote_day_columns(tmp.path(), date, ClosedMinutePeriod::M5, QuoteColumnGroup::Peaks).unwrap(),
            Some(decoded_peaks.clone()),
        );
        assert_eq!(
            read_closed_quote_day_columns(tmp.path(), date, ClosedMinutePeriod::M5, QuoteColumnGroup::Totals).unwrap(),
            Some(decoded_totals.clone()),
        );

        let mut corrupted_peaks_only = encoded.clone();
        let columns_start = encoded.len() - (ALL_COLUMNS_MASK.count_ones() as usize) * day.bar_count() * 4;
        corrupted_peaks_only[columns_start..columns_start + 4].copy_from_slice(&12_345u32.to_le_bytes());
        corrupted_peaks_only[columns_start + day.bar_count() * 4..columns_start + day.bar_count() * 4 + 4]
            .copy_from_slice(&0u32.to_le_bytes());
        assert_eq!(decode_quote_day_columns(&corrupted_peaks_only, QuoteColumnGroup::Peaks).unwrap_err().kind(), io::ErrorKind::InvalidData);
        fs::write(&path, &corrupted_peaks_only).unwrap();
        assert_eq!(
            read_closed_quote_day_columns(tmp.path(), date, ClosedMinutePeriod::M5, QuoteColumnGroup::Peaks).unwrap_err().kind(),
            io::ErrorKind::InvalidData,
        );
        assert_eq!(
            read_closed_quote_day_columns(tmp.path(), date, ClosedMinutePeriod::M5, QuoteColumnGroup::Totals).unwrap(),
            Some(decoded_totals.clone()),
        );

        let peak_only_day = ClosedDayQuotes {
            column_mask: PEAK_COLUMNS_MASK,
            totals: None,
            ..day.clone()
        };
        let peak_only_bytes = encode_quote_day(&peak_only_day);
        let peak_only_all = decode_quote_day(&peak_only_bytes).unwrap();
        assert_eq!(peak_only_all.peaks, day.peaks);
        assert_eq!(peak_only_all.totals, None);
        let peak_only_totals = decode_quote_day_columns(&peak_only_bytes, QuoteColumnGroup::Totals).unwrap();
        assert_eq!(peak_only_totals.peaks, None);
        assert_eq!(peak_only_totals.totals, None);

        let mut forward_bytes = encoded.clone();
        let extended_mask = ALL_COLUMNS_MASK | (1u16 << 6);
        forward_bytes[14..16].copy_from_slice(&extended_mask.to_le_bytes());
        for bar in 0..day.bar_count() {
            forward_bytes.extend_from_slice(&((bar as u32) + 777).to_le_bytes());
        }
        let fwd_all = decode_quote_day(&forward_bytes).unwrap();
        assert_eq!(fwd_all.column_mask, extended_mask);
        assert_eq!(fwd_all.peaks, day.peaks);
        assert_eq!(fwd_all.totals, day.totals);
        assert_eq!(decode_quote_day_columns(&forward_bytes, QuoteColumnGroup::Peaks).unwrap().peaks, day.peaks);
        assert_eq!(decode_quote_day_columns(&forward_bytes, QuoteColumnGroup::Totals).unwrap().totals, day.totals);
        fs::write(&path, &forward_bytes).unwrap();
        assert_eq!(
            read_closed_quote_day_columns(tmp.path(), date, ClosedMinutePeriod::M5, QuoteColumnGroup::Totals).unwrap().unwrap().totals,
            day.totals,
        );

        assert!(decode_quote_day(&encoded[..16]).is_err());

        let mut bad_magic = encoded.clone();
        bad_magic[0..4].copy_from_slice(b"VMB1");
        assert!(decode_quote_day(&bad_magic).is_err());

        let mut bad_version = encoded.clone();
        bad_version[4..8].copy_from_slice(&99u32.to_le_bytes());
        assert!(decode_quote_day(&bad_version).is_err());

        let mut bad_date = encoded.clone();
        bad_date[8..12].copy_from_slice(&20_261_345u32.to_le_bytes());
        assert!(decode_quote_day(&bad_date).is_err());

        let mut bad_period = encoded.clone();
        bad_period[12..14].copy_from_slice(&7u16.to_le_bytes());
        assert!(decode_quote_day(&bad_period).is_err());

        let mut huge_bars = encoded.clone();
        huge_bars[20..24].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode_quote_day(&huge_bars).is_err());

        let truncated = encoded[..encoded.len() - 1].to_vec();
        assert!(decode_quote_day(&truncated).is_err());

        let mut trailing = encoded.clone();
        trailing.push(0);
        assert!(decode_quote_day(&trailing).is_err());

        let mut unsorted_symbols = day.clone();
        unsorted_symbols.symbols.swap(0, 1);
        assert!(decode_quote_day(&encode_quote_day(&unsorted_symbols)).is_err());

        let mut dup_symbols = day.clone();
        dup_symbols.symbols[1] = dup_symbols.symbols[0].clone();
        assert!(decode_quote_day(&encode_quote_day(&dup_symbols)).is_err());

        let mut bad_offsets = day.clone();
        bad_offsets.offsets = vec![0, 3, 2];
        assert!(decode_quote_day(&encode_quote_day(&bad_offsets)).is_err());

        let mut unaligned_minute = day.clone();
        unaligned_minute.minutes[0] = 541;
        assert!(decode_quote_day(&encode_quote_day(&unaligned_minute)).is_err());

        let mut unsorted_minute = day.clone();
        unsorted_minute.minutes[0] = 550;
        unsorted_minute.minutes[1] = 540;
        assert!(decode_quote_day(&encode_quote_day(&unsorted_minute)).is_err());

        let mut half_zero_peak = day.clone();
        half_zero_peak.peaks.as_mut().unwrap().ask_price_won[0] = 10_000;
        half_zero_peak.peaks.as_mut().unwrap().ask_qty[0] = 0;
        assert!(decode_quote_day(&encode_quote_day(&half_zero_peak)).is_err());

        let empty_day = aggregate_quote_day(date, ClosedMinutePeriod::M1, &BTreeMap::new(), 1_795_400_000);
        assert_eq!(decode_quote_day(&encode_quote_day(&empty_day)).unwrap(), empty_day);
        assert_eq!(QUOTE_CELL_LIVE_RETAIN_DAYS, 7);
        for (period, expected_name) in [
            (ClosedMinutePeriod::M1, "1m.quote.bin"),
            (ClosedMinutePeriod::M3, "3m.quote.bin"),
            (ClosedMinutePeriod::M5, "5m.quote.bin"),
            (ClosedMinutePeriod::M10, "10m.quote.bin"),
            (ClosedMinutePeriod::M15, "15m.quote.bin"),
            (ClosedMinutePeriod::M30, "30m.quote.bin"),
            (ClosedMinutePeriod::M60, "60m.quote.bin"),
        ] {
            assert_eq!(closed_quote_file_name(period), expected_name);
        }
    }

    #[test]
    fn disk_retention_before_corrupt_skip_and_closed_quotes_file_reader() {
        let tmp = tempfile::tempdir().unwrap();
        let d1 = KstDate::new(2026, 12, 1).unwrap();
        let d2 = KstDate::new(2026, 12, 2).unwrap();
        let d3 = KstDate::new(2026, 12, 3).unwrap();
        let d4 = KstDate::new(2026, 12, 4).unwrap();

        for d in [d1, d2, d3, d4] {
            write_quote_file(tmp.path(), &sample_day(d, ClosedMinutePeriod::M1));
        }
        assert_eq!(available_closed_quote_days(tmp.path(), ClosedMinutePeriod::M1).unwrap(), vec![d1, d2, d3, d4]);

        let period_all = read_closed_quote_period(tmp.path(), ClosedMinutePeriod::M1, QuoteColumnGroup::Totals).unwrap();
        assert_eq!(period_all.skipped_corrupt, 0);
        assert_eq!(period_all.days.iter().map(|d| d.date).collect::<Vec<_>>(), vec![d3, d4]);
        assert!(period_all.days.iter().all(|d| d.peaks.is_none() && d.totals.is_some()));

        let before_d4 = read_closed_quote_period_before(tmp.path(), ClosedMinutePeriod::M1, d4, QuoteColumnGroup::Peaks).unwrap();
        assert_eq!(before_d4.skipped_corrupt, 0);
        assert_eq!(before_d4.days.iter().map(|d| d.date).collect::<Vec<_>>(), vec![d2, d3]);
        assert!(before_d4.days.iter().all(|d| d.peaks.is_some() && d.totals.is_none()));

        let corrupt_path = closed_quote_path(tmp.path(), &d3.yyyymmdd(), ClosedMinutePeriod::M1);
        fs::write(&corrupt_path, b"corrupt").unwrap();
        let with_corrupt = read_closed_quote_period(tmp.path(), ClosedMinutePeriod::M1, QuoteColumnGroup::All).unwrap();
        assert_eq!(with_corrupt.skipped_corrupt, 1);
        assert_eq!(with_corrupt.days.iter().map(|d| d.date).collect::<Vec<_>>(), vec![d4]);

        let mismatched = sample_day(d1, ClosedMinutePeriod::M5);
        let wrong_path = closed_quote_path(tmp.path(), &d2.yyyymmdd(), ClosedMinutePeriod::M5);
        fs::create_dir_all(wrong_path.parent().unwrap()).unwrap();
        fs::write(&wrong_path, encode_quote_day(&mismatched)).unwrap();
        assert!(read_closed_quote_day(tmp.path(), d2, ClosedMinutePeriod::M5).is_err());

        let closed_quotes_dir = quote_closed_day_dir(tmp.path(), "20261203");
        let closed_quotes = ClosedQuotes {
            minutes: vec![krx_quote_minute(
                540,
                32_450,
                false,
                ladder(&[(70_100, 100)], &[(70_000, 200)]),
                ladder(&[(70_100, 300)], &[(70_000, 400)]),
            )],
            gaps: vec![(32_600, 32_700)],
        };
        write_closed_quotes(&closed_quotes_dir, "20261203", "005930", &closed_quotes).unwrap();
        let read_back = read_closed_quotes_file(&closed_quotes_dir.join("005930.json.gz")).unwrap();
        assert_eq!(read_back, closed_quotes);
    }

    #[test]
    fn equivalence_property_test_matches_depth_points_and_total_points_across_all_7_periods() {
        let date = KstDate::new(2026, 11, 23).unwrap();
        let day_start_unix = kst(date, 0, 0, 0).unix();
        let now = kst(date, 20, 0, 0);
        let mut rng = SplitMix64::new(0x51a7_c0de_2026_1203);

        for case in 0..250usize {
            let mut chosen_minutes: BTreeSet<u16> = BTreeSet::new();
            let count = 1 + rng.range_usize(45);
            for _ in 0..count {
                let minute = if rng.chance(1, 5) {
                    (920 + rng.range_usize(40)) as u16
                } else {
                    (480 + rng.range_usize(720)) as u16
                };
                chosen_minutes.insert(minute);
            }

            let mut minutes: Vec<QuoteMinute> = chosen_minutes
                .into_iter()
                .map(|minute| random_quote_minute(&mut rng, minute))
                .collect();

            for i in (1..minutes.len()).rev() {
                let j = rng.range_usize(i + 1);
                minutes.swap(i, j);
            }

            let day = QuoteDay { closed: true, minutes, gaps: Vec::new() };
            let extracted = extract_day_quote_cells(&day.minutes);
            let mut by_symbol = BTreeMap::new();
            by_symbol.insert("005930".to_owned(), extracted.clone());

            for period in ClosedMinutePeriod::ALL {
                let step = period.minutes();
                let occupied_buckets: BTreeSet<u16> = day.minutes.iter().map(|m| m.minute - (m.minute % step)).collect();

                let aggregated = aggregate_quote_cells(period, &extracted);
                let closed_day = aggregate_quote_day(date, period, &by_symbol, 1_795_400_000);
                let encoded = encode_quote_day(&closed_day);
                let decoded_peaks = decode_quote_day_columns(&encoded, QuoteColumnGroup::Peaks).unwrap();
                let decoded_totals = decode_quote_day_columns(&encoded, QuoteColumnGroup::Totals).unwrap();

                let expected_depth: BTreeMap<u16, (u32, u32, u32, u32)> = bars::depth_points(
                    date,
                    &day,
                    period.to_domain(),
                    MinuteVenue::Krx,
                    QuoteDepthSource::PriceMax,
                    now,
                    None,
                )
                .into_iter()
                .filter_map(|point| {
                    let bucket = ((point.t.0 - day_start_unix) / 60) as u16;
                    if !occupied_buckets.contains(&bucket) {
                        return None;
                    }
                    let (ap, aq) = chart_top_level_one(&point.asks);
                    let (bp, bq) = chart_top_level_one(&point.bids);
                    Some((bucket, (ap, aq, bp, bq)))
                })
                .collect();

                let actual_agg_peaks: BTreeMap<u16, (u32, u32, u32, u32)> = aggregated
                    .iter()
                    .filter(|(_, cell)| cell.has_peak())
                    .map(|&(bucket, cell)| (bucket, (cell.ask_price_won, cell.ask_qty, cell.bid_price_won, cell.bid_qty)))
                    .collect();

                let actual_decoded_peaks: BTreeMap<u16, (u32, u32, u32, u32)> = decoded_peaks
                    .stock_cells("005930")
                    .filter(|(_, cell)| cell.has_peak())
                    .map(|(bucket, cell)| (bucket, (cell.ask_price_won, cell.ask_qty, cell.bid_price_won, cell.bid_qty)))
                    .collect();

                assert_eq!(actual_agg_peaks, expected_depth, "case={case} period={period:?} agg peaks mismatch");
                assert_eq!(actual_decoded_peaks, expected_depth, "case={case} period={period:?} decoded peaks mismatch");

                let expected_totals: BTreeMap<u16, (u32, u32)> = bars::total_points(
                    date,
                    &day,
                    period.to_domain(),
                    MinuteVenue::Krx,
                    now,
                    None,
                )
                .into_iter()
                .filter_map(|point| {
                    let bucket = ((point.t.0 - day_start_unix) / 60) as u16;
                    if !occupied_buckets.contains(&bucket) {
                        return None;
                    }
                    Some((bucket, (u32::try_from(point.ask).unwrap(), u32::try_from(point.bid).unwrap())))
                })
                .collect();

                let actual_agg_totals: BTreeMap<u16, (u32, u32)> = aggregated
                    .iter()
                    .filter(|(_, cell)| cell.has_totals())
                    .map(|&(bucket, cell)| (bucket, (cell.tot_ask, cell.tot_bid)))
                    .collect();

                let actual_decoded_totals: BTreeMap<u16, (u32, u32)> = decoded_totals
                    .stock_cells("005930")
                    .filter(|(_, cell)| cell.has_totals())
                    .map(|(bucket, cell)| (bucket, (cell.tot_ask, cell.tot_bid)))
                    .collect();

                assert_eq!(actual_agg_totals, expected_totals, "case={case} period={period:?} agg totals mismatch");
                assert_eq!(actual_decoded_totals, expected_totals, "case={case} period={period:?} decoded totals mismatch");
            }
        }
    }

    fn random_quote_minute(rng: &mut SplitMix64, minute: u16) -> QuoteMinute {
        let single_price = if (920..=930).contains(&minute) {
            rng.chance(3, 5)
        } else {
            rng.chance(1, 6)
        };
        let empty_close = rng.chance(1, 8);
        let krx_close = if empty_close {
            Ladder::default()
        } else {
            random_ladder(rng, true)
        };
        let empty_price_max = rng.chance(1, 10);
        let krx_price_max = if empty_price_max {
            Ladder::default()
        } else {
            random_ladder(rng, false)
        };
        let noise_ladder = Ladder {
            asks: vec![LevelQty(500_000, 999_999_999), LevelQty(500_500, 888_888_888)],
            bids: vec![LevelQty(499_500, 999_999_999), LevelQty(499_000, 888_888_888)],
        };
        QuoteMinute {
            minute,
            close_sec: u32::from(minute) * 60 + (rng.range_usize(60) as u32),
            single_price,
            combined: VenueQuote {
                close: noise_ladder.clone(),
                peak: noise_ladder.clone(),
                price_max: noise_ladder.clone(),
            },
            krx: VenueQuote {
                close: krx_close,
                peak: Ladder::default(),
                price_max: krx_price_max,
            },
            nxt: VenueQuote {
                close: noise_ladder.clone(),
                peak: noise_ladder.clone(),
                price_max: noise_ladder,
            },
        }
    }

    fn random_ladder(rng: &mut SplitMix64, guarantee_non_empty: bool) -> Ladder {
        let mode = rng.range_usize(10);
        let include_asks = mode != 0;
        let include_bids = mode != 1;
        let mut asks = if include_asks {
            random_side_levels(rng, 10_100, true)
        } else {
            Vec::new()
        };
        let bids = if include_bids {
            random_side_levels(rng, 10_000, false)
        } else {
            Vec::new()
        };
        if guarantee_non_empty && asks.is_empty() && bids.is_empty() {
            asks.push(LevelQty(10_100, 100));
        }
        Ladder { asks, bids }
    }

    fn random_side_levels(rng: &mut SplitMix64, base_price: i64, ascending: bool) -> Vec<LevelQty> {
        let tied_qtys = [500i64, 1_000, 2_500, 5_000];
        let level_count = 1 + rng.range_usize(6);
        let mut prices: BTreeSet<i64> = BTreeSet::new();
        for _ in 0..level_count {
            let offset = rng.range_i64(0, 9) * 100;
            let price = if ascending { base_price + offset } else { base_price - offset };
            prices.insert(price);
        }
        let mut levels: Vec<LevelQty> = prices
            .into_iter()
            .map(|price| {
                let qty = if rng.chance(1, 2) {
                    tied_qtys[rng.range_usize(tied_qtys.len())]
                } else {
                    rng.range_i64(1, 50_000)
                };
                LevelQty(price, qty)
            })
            .collect();
        if !ascending {
            levels.reverse();
        }
        levels
    }
}
