use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::thread;

use arrow_array::{Array, BooleanArray, Int32Array, Int64Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema};
use domain::{KstDate, KstTime, Period, StockCode, TimeOfDay};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::arrow::{ArrowWriter, ProjectionMask};
use parquet::basic::{Compression, Encoding, ZstdLevel};
use parquet::file::metadata::KeyValue;
use parquet::file::properties::WriterProperties;
use parquet::schema::types::ColumnPath;
use server::market_source::stream::TradeSide;
use server::micro_series::{TickTier, classify_tick_tier, is_foreign_broker_name};
use server::shared_data::micro_minutes::{
    self, COL_BUY_VOLUME, COL_FOREIGN_EST_NET_QTY, COL_LARGE_NET_WON, COL_MID_NET_WON, COL_MINUTE, COL_PROGRAM_BUY_MILLION_WON,
    COL_PROGRAM_NET_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_QTY, COL_PROGRAM_SELL_MILLION_WON, COL_RETAIL_NET_WON, COL_SELL_VOLUME, COL_SYMBOL,
    COL_TOP5_FOREIGN_NET_QTY, COL_TOTAL_TRADED_WON, COL_TRADES, COL_WHALE_NET_WON, DELTA_ENCODED_COLUMNS, FORMAT_VERSION, METADATA_BUCKET,
    METADATA_BUCKETS, METADATA_FORMAT_VERSION,
};

use super::complete::{COMPLETE_FILE_NAME, REPLACED_SUFFIX};
use super::merge::{ROW_GROUP_ROWS, into_io};
use super::schema::{RECV_MS_COLUMN, SYMBOL_COLUMN};
use super::store_dir;
use crate::protocol::STOCK_ITEM_SUFFIX;

const TRADE_TYPE: &str = "0B";
const PROGRAM_TYPE: &str = "0w";
const BROKER_TYPE: &str = "0F";
const STORE_FOLDER: &str = "store";
const SPILL_FOLDER: &str = ".spill";
const BATCH_ROWS: usize = 16_384;
const MINUTES_PER_DAY: usize = 1440;
const DAY_MILLIS: i64 = 86_400_000;
const PARQUET_ZSTD_LEVEL: i32 = 3;
const BROKER_RANKS: usize = 5;
const DATE_FOLDER_LEN: usize = 8;

const FLAG_HAS_PROGRAM: u8 = 1 << 0;
const FLAG_HAS_FOREIGN_EST: u8 = 1 << 1;
const FLAG_HAS_TOP5_FOREIGN: u8 = 1 << 2;

const SELL_NAME_COLS: [&str; BROKER_RANKS] = ["f141", "f142", "f143", "f144", "f145"];
const SELL_CODE_COLS: [&str; BROKER_RANKS] = ["f146", "f147", "f148", "f149", "f150"];
const SELL_QTY_COLS: [&str; BROKER_RANKS] = ["f161", "f162", "f163", "f164", "f165"];
const BUY_NAME_COLS: [&str; BROKER_RANKS] = ["f151", "f152", "f153", "f154", "f155"];
const BUY_CODE_COLS: [&str; BROKER_RANKS] = ["f156", "f157", "f158", "f159", "f160"];
const BUY_QTY_COLS: [&str; BROKER_RANKS] = ["f171", "f172", "f173", "f174", "f175"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicroMinutesReport {
    pub date: u32,
    pub stocks: usize,
    pub rows: u64,
    pub files: usize,
    pub bytes: u64,
    pub dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicroMinutesRangeOptions {
    pub data_dir: PathBuf,
    pub shared_dir: PathBuf,
    pub from: u32,
    pub to: u32,
    pub threads: usize,
    pub buckets: usize,
    pub overwrite: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MicroMinutesBackfillReport {
    pub written: Vec<MicroMinutesReport>,
    pub skipped: Vec<u32>,
    pub failed: Vec<(u32, String)>,
}

#[derive(Clone, Copy, Default)]
struct TickSlot {
    whale_won: i128,
    large_won: i128,
    mid_won: i128,
    retail_won: i128,
    total_traded_won: u128,
    tick_count: u64,
    buy_vol: u64,
    sell_vol: u64,
}

#[derive(Clone, Copy)]
struct ProgramSlot {
    net_buy_qty: i64,
    net_buy_amount_million_won: i64,
    buy_amount_million_won: u64,
    sell_amount_million_won: u64,
}

#[derive(Clone, Copy)]
struct BrokerSlot {
    foreign_est_net_qty: Option<i64>,
    top5_foreign_net_qty: i64,
}

#[derive(Clone, Copy, Default)]
struct MinuteSlot {
    tick: TickSlot,
    program: Option<ProgramSlot>,
    broker: Option<BrokerSlot>,
}

impl MinuteSlot {
    fn has_any(&self) -> bool {
        self.tick.tick_count > 0 || self.program.is_some() || self.broker.is_some()
    }
}

struct StockMinuteSlots {
    minutes: Box<[MinuteSlot]>,
}

impl StockMinuteSlots {
    fn new() -> Self {
        Self { minutes: vec![MinuteSlot::default(); MINUTES_PER_DAY].into_boxed_slice() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct MicroMinuteRow {
    symbol: String,
    minute: i32,
    trades: i64,
    buy_volume: i64,
    sell_volume: i64,
    total_traded_won: i64,
    whale_net_won: i64,
    large_net_won: i64,
    mid_net_won: i64,
    retail_net_won: i64,
    program_net_buy_qty: Option<i64>,
    program_net_buy_million_won: Option<i64>,
    program_buy_million_won: Option<i64>,
    program_sell_million_won: Option<i64>,
    foreign_est_net_qty: Option<i64>,
    top5_foreign_net_qty: Option<i64>,
}

struct BucketWriteResult {
    stocks: usize,
    rows: u64,
    bytes: u64,
}

struct BuildStats {
    stocks: usize,
    rows: u64,
    files: usize,
    bytes: u64,
}

struct DayBounds {
    day_start_sec: i64,
    day_start_ms: i64,
    day_end_ms: i64,
}

impl DayBounds {
    fn parse(date: u32) -> io::Result<Self> {
        let date_text = date.to_string();
        let kst_date = KstDate::parse_yyyymmdd(&date_text)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, format!("{date}는 날짜가 아니다")))?;
        let day_start_sec = KstTime::from_kst_civil(kst_date, TimeOfDay::MIDNIGHT).unix();
        let day_start_ms = day_start_sec * 1000;
        Ok(Self { day_start_sec, day_start_ms, day_end_ms: day_start_ms + DAY_MILLIS })
    }

    fn contains_ms(&self, recv_ms: i64) -> bool {
        recv_ms >= self.day_start_ms && recv_ms < self.day_end_ms
    }

    fn minute_from_hhmmss(&self, hhmmss: TimeOfDay) -> usize {
        let at = KstTime::from_unix(self.day_start_sec + i64::from(hhmmss.secs()));
        let bucket = Period::M1.trade_bucket(at).start().unix();
        ((bucket - self.day_start_sec) / 60) as usize
    }

    fn minute_from_recv_ms(&self, recv_ms: i64) -> Option<usize> {
        let unix_sec = recv_ms.div_euclid(1000);
        let bucket = Period::M1.trade_bucket(KstTime::from_unix(unix_sec)).start().unix();
        let offset = bucket - self.day_start_sec;
        if offset < 0 || offset >= (MINUTES_PER_DAY as i64) * 60 {
            return None;
        }
        Some((offset / 60) as usize)
    }
}

pub fn write_micro_minutes(data_dir: &Path, shared_dir: &Path, date: u32, threads: usize, buckets: usize) -> io::Result<MicroMinutesReport> {
    write_micro_minutes_with_hook(data_dir, shared_dir, date, threads, buckets, |_| Ok(()))
}

fn write_micro_minutes_with_hook(
    data_dir: &Path,
    shared_dir: &Path,
    date: u32,
    threads: usize,
    buckets: usize,
    on_bucket_written: impl Fn(usize) -> io::Result<()> + Sync,
) -> io::Result<MicroMinutesReport> {
    if buckets == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "버킷 수는 1 이상이어야 합니다"));
    }
    let bounds = DayBounds::parse(date)?;
    let day_store = store_dir(data_dir, date);
    if !day_store.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, format!("{}가 없다", day_store.display())));
    }

    let root = micro_minutes::root_dir(shared_dir);
    crate::fs_util::recover_interrupted_dir_swaps(&root, REPLACED_SUFFIX, None)?;
    fs::create_dir_all(&root)?;

    let date_text = date.to_string();
    let tmp_dir = micro_minutes::day_dir(shared_dir, &format!("{date_text}.tmp"));
    remove_if_exists(&tmp_dir)?;
    fs::create_dir_all(&tmp_dir)?;

    let stats = match build_day_in_tmp(&day_store, &tmp_dir, &bounds, threads, buckets, &on_bucket_written) {
        Ok(stats) => stats,
        Err(error) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err(error);
        }
    };

    let final_dir = micro_minutes::day_dir(shared_dir, &date_text);
    crate::fs_util::swap_directory(&tmp_dir, &final_dir, &format!("{date_text}{REPLACED_SUFFIX}"))?;
    remove_leftover_replaced(&root, &date_text);

    Ok(MicroMinutesReport {
        date,
        stocks: stats.stocks,
        rows: stats.rows,
        files: stats.files,
        bytes: stats.bytes,
        dir: final_dir,
    })
}

pub fn backfill_micro_minutes(options: &MicroMinutesRangeOptions) -> io::Result<MicroMinutesBackfillReport> {
    if options.from > options.to {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "--from은 --to보다 늦을 수 없습니다"));
    }
    if options.buckets == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "버킷 수는 1 이상이어야 합니다"));
    }
    let candidates = complete_days_in_range(&options.data_dir, options.from, options.to)?;
    let mut report = MicroMinutesBackfillReport::default();
    for date in candidates {
        let day_dir = micro_minutes::day_dir(&options.shared_dir, &date.to_string());
        if !options.overwrite && day_dir.is_dir() {
            report.skipped.push(date);
            continue;
        }
        match write_micro_minutes(&options.data_dir, &options.shared_dir, date, options.threads, options.buckets) {
            Ok(written) => report.written.push(written),
            Err(error) => report.failed.push((date, error.to_string())),
        }
    }
    Ok(report)
}

fn complete_days_in_range(data_dir: &Path, from: u32, to: u32) -> io::Result<Vec<u32>> {
    let entries = match fs::read_dir(data_dir.join(STORE_FOLDER)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut dates = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|text| text.len() == DATE_FOLDER_LEN && KstDate::parse_yyyymmdd(text).is_some()) else {
            continue;
        };
        if entry.file_type()?.is_dir()
            && let Ok(date) = name.parse::<u32>()
            && date >= from
            && date <= to
            && store_dir(data_dir, date).join(COMPLETE_FILE_NAME).is_file()
        {
            dates.push(date);
        }
    }
    dates.sort_unstable();
    Ok(dates)
}

fn build_day_in_tmp(
    day_store: &Path,
    tmp_dir: &Path,
    bounds: &DayBounds,
    threads: usize,
    output_buckets: usize,
    on_bucket_written: &(impl Fn(usize) -> io::Result<()> + Sync),
) -> io::Result<BuildStats> {
    let raw_files = collect_raw_bucket_names(day_store)?;
    if raw_files.is_empty() {
        return Ok(BuildStats { stocks: 0, rows: 0, files: 0, bytes: 0 });
    }

    let spill_dir = tmp_dir.join(SPILL_FOLDER);
    fs::create_dir_all(&spill_dir)?;

    let scan_workers = threads.max(1).min(raw_files.len());
    let next_raw = AtomicUsize::new(0);
    let scan_failure: Mutex<Option<io::Error>> = Mutex::new(None);
    let touched_buckets: Mutex<BTreeSet<usize>> = Mutex::new(BTreeSet::new());

    thread::scope(|scope| {
        let raw_files_ref = &raw_files;
        let spill_dir_ref = &spill_dir;
        let next_raw_ref = &next_raw;
        let scan_failure_ref = &scan_failure;
        let touched_buckets_ref = &touched_buckets;
        for worker_id in 0..scan_workers {
            scope.spawn(move || {
                let mut local_touched = BTreeSet::new();
                loop {
                    if scan_failure_ref.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some() {
                        return;
                    }
                    let index = next_raw_ref.fetch_add(1, Ordering::Relaxed);
                    let Some(file_name) = raw_files_ref.get(index) else { break };
                    match process_raw_bucket(day_store, file_name, bounds, output_buckets, spill_dir_ref, worker_id) {
                        Ok(buckets) => local_touched.extend(buckets),
                        Err(error) => {
                            scan_failure_ref.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert(error);
                            return;
                        }
                    }
                }
                touched_buckets_ref.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).extend(local_touched);
            });
        }
    });

    if let Some(error) = scan_failure.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()) {
        return Err(error);
    }

    let buckets_to_write: Vec<usize> = touched_buckets.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()).into_iter().collect();
    if buckets_to_write.is_empty() {
        fs::remove_dir_all(&spill_dir)?;
        return Ok(BuildStats { stocks: 0, rows: 0, files: 0, bytes: 0 });
    }

    let write_workers = threads.max(1).min(buckets_to_write.len());
    let next_out = AtomicUsize::new(0);
    let write_failure: Mutex<Option<io::Error>> = Mutex::new(None);
    let total_stocks = AtomicUsize::new(0);
    let total_rows = AtomicU64::new(0);
    let total_files = AtomicUsize::new(0);
    let total_bytes = AtomicU64::new(0);

    thread::scope(|scope| {
        for _ in 0..write_workers {
            scope.spawn(|| {
                loop {
                    if write_failure.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some() {
                        return;
                    }
                    let index = next_out.fetch_add(1, Ordering::Relaxed);
                    let Some(&out_bucket) = buckets_to_write.get(index) else { return };
                    match finalize_output_bucket(&spill_dir, scan_workers, tmp_dir, out_bucket, output_buckets, on_bucket_written) {
                        Ok(Some(result)) => {
                            total_stocks.fetch_add(result.stocks, Ordering::Relaxed);
                            total_rows.fetch_add(result.rows, Ordering::Relaxed);
                            total_files.fetch_add(1, Ordering::Relaxed);
                            total_bytes.fetch_add(result.bytes, Ordering::Relaxed);
                        }
                        Ok(None) => {}
                        Err(error) => {
                            write_failure.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert(error);
                            return;
                        }
                    }
                }
            });
        }
    });

    if let Some(error) = write_failure.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()) {
        return Err(error);
    }

    fs::remove_dir_all(&spill_dir)?;
    Ok(BuildStats {
        stocks: total_stocks.load(Ordering::Relaxed),
        rows: total_rows.load(Ordering::Relaxed),
        files: total_files.load(Ordering::Relaxed),
        bytes: total_bytes.load(Ordering::Relaxed),
    })
}

fn collect_raw_bucket_names(day_store: &Path) -> io::Result<Vec<String>> {
    let mut names = BTreeSet::new();
    for type_code in [TRADE_TYPE, PROGRAM_TYPE, BROKER_TYPE] {
        let folder = day_store.join(type_code);
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        for entry in entries {
            let entry = entry?;
            if let Some(name) = entry.file_name().to_str()
                && name.ends_with(".parquet")
            {
                names.insert(name.to_owned());
            }
        }
    }
    Ok(names.into_iter().collect())
}

fn process_raw_bucket(
    day_store: &Path,
    file_name: &str,
    bounds: &DayBounds,
    output_buckets: usize,
    spill_dir: &Path,
    worker_id: usize,
) -> io::Result<BTreeSet<usize>> {
    let mut stocks: BTreeMap<String, StockMinuteSlots> = BTreeMap::new();

    let trade_path = day_store.join(TRADE_TYPE).join(file_name);
    if trade_path.is_file() {
        scan_trades_file(&trade_path, bounds, &mut stocks)?;
    }

    let program_path = day_store.join(PROGRAM_TYPE).join(file_name);
    if program_path.is_file() {
        scan_programs_file(&program_path, bounds, &mut stocks)?;
    }

    let broker_path = day_store.join(BROKER_TYPE).join(file_name);
    if broker_path.is_file() {
        scan_brokers_file(&broker_path, bounds, &mut stocks)?;
    }

    let mut by_output_bucket: BTreeMap<usize, Vec<MicroMinuteRow>> = BTreeMap::new();
    for (symbol, stock_slots) in stocks {
        let out_bucket = micro_minutes::bucket_of(&symbol, output_buckets);
        for (minute, slot) in stock_slots.minutes.iter().enumerate() {
            if !slot.has_any() {
                continue;
            }
            by_output_bucket.entry(out_bucket).or_default().push(slot_to_row(&symbol, minute as i32, slot));
        }
    }

    let mut touched = BTreeSet::new();
    for (out_bucket, rows) in by_output_bucket {
        if rows.is_empty() {
            continue;
        }
        let path = spill_file_path(spill_dir, worker_id, out_bucket);
        append_spill_rows(&path, &rows)?;
        touched.insert(out_bucket);
    }
    Ok(touched)
}

fn slot_to_row(symbol: &str, minute: i32, slot: &MinuteSlot) -> MicroMinuteRow {
    let (program_net_buy_qty, program_net_buy_million_won, program_buy_million_won, program_sell_million_won) = match slot.program {
        Some(program) => (
            Some(program.net_buy_qty),
            Some(program.net_buy_amount_million_won),
            Some(clamp_u64_to_i64(program.buy_amount_million_won)),
            Some(clamp_u64_to_i64(program.sell_amount_million_won)),
        ),
        None => (None, None, None, None),
    };
    let (foreign_est_net_qty, top5_foreign_net_qty) = match slot.broker {
        Some(broker) => (broker.foreign_est_net_qty, Some(broker.top5_foreign_net_qty)),
        None => (None, None),
    };
    MicroMinuteRow {
        symbol: symbol.to_owned(),
        minute,
        trades: clamp_u64_to_i64(slot.tick.tick_count),
        buy_volume: clamp_u64_to_i64(slot.tick.buy_vol),
        sell_volume: clamp_u64_to_i64(slot.tick.sell_vol),
        total_traded_won: clamp_u128_to_i64(slot.tick.total_traded_won),
        whale_net_won: clamp_i128_to_i64(slot.tick.whale_won),
        large_net_won: clamp_i128_to_i64(slot.tick.large_won),
        mid_net_won: clamp_i128_to_i64(slot.tick.mid_won),
        retail_net_won: clamp_i128_to_i64(slot.tick.retail_won),
        program_net_buy_qty,
        program_net_buy_million_won,
        program_buy_million_won,
        program_sell_million_won,
        foreign_est_net_qty,
        top5_foreign_net_qty,
    }
}

fn spill_file_path(spill_dir: &Path, worker_id: usize, out_bucket: usize) -> PathBuf {
    spill_dir.join(format!("w{worker_id}-{out_bucket:03}.bin"))
}

fn append_spill_rows(path: &Path, rows: &[MicroMinuteRow]) -> io::Result<()> {
    let file = OpenOptions::new().create(true).append(true).open(path)?;
    let mut writer = BufWriter::new(file);
    for row in rows {
        let symbol_bytes = row.symbol.as_bytes();
        let len = u16::try_from(symbol_bytes.len()).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "종목 코드가 너무 길다"))?;
        writer.write_all(&len.to_le_bytes())?;
        writer.write_all(symbol_bytes)?;
        writer.write_all(&row.minute.to_le_bytes())?;
        writer.write_all(&row.trades.to_le_bytes())?;
        writer.write_all(&row.buy_volume.to_le_bytes())?;
        writer.write_all(&row.sell_volume.to_le_bytes())?;
        writer.write_all(&row.total_traded_won.to_le_bytes())?;
        writer.write_all(&row.whale_net_won.to_le_bytes())?;
        writer.write_all(&row.large_net_won.to_le_bytes())?;
        writer.write_all(&row.mid_net_won.to_le_bytes())?;
        writer.write_all(&row.retail_net_won.to_le_bytes())?;

        let mut flags = 0u8;
        if row.program_net_buy_million_won.is_some() {
            flags |= FLAG_HAS_PROGRAM;
        }
        if row.foreign_est_net_qty.is_some() {
            flags |= FLAG_HAS_FOREIGN_EST;
        }
        if row.top5_foreign_net_qty.is_some() {
            flags |= FLAG_HAS_TOP5_FOREIGN;
        }
        writer.write_all(&[flags])?;
        if let (Some(net_qty), Some(net_m), Some(buy_m), Some(sell_m)) = (
            row.program_net_buy_qty,
            row.program_net_buy_million_won,
            row.program_buy_million_won,
            row.program_sell_million_won,
        ) {
            writer.write_all(&net_qty.to_le_bytes())?;
            writer.write_all(&net_m.to_le_bytes())?;
            writer.write_all(&buy_m.to_le_bytes())?;
            writer.write_all(&sell_m.to_le_bytes())?;
        }
        if let Some(est) = row.foreign_est_net_qty {
            writer.write_all(&est.to_le_bytes())?;
        }
        if let Some(top5) = row.top5_foreign_net_qty {
            writer.write_all(&top5.to_le_bytes())?;
        }
    }
    writer.flush()
}

fn read_spill_rows(path: &Path, out: &mut Vec<MicroMinuteRow>) -> io::Result<()> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let mut reader = BufReader::new(file);
    loop {
        if reader.fill_buf()?.is_empty() {
            return Ok(());
        }
        let mut len_buf = [0u8; 2];
        reader.read_exact(&mut len_buf)?;
        let len = usize::from(u16::from_le_bytes(len_buf));
        let mut symbol_buf = vec![0u8; len];
        reader.read_exact(&mut symbol_buf)?;
        let symbol = String::from_utf8(symbol_buf).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        let minute = read_i32(&mut reader)?;
        let trades = read_i64(&mut reader)?;
        let buy_volume = read_i64(&mut reader)?;
        let sell_volume = read_i64(&mut reader)?;
        let total_traded_won = read_i64(&mut reader)?;
        let whale_net_won = read_i64(&mut reader)?;
        let large_net_won = read_i64(&mut reader)?;
        let mid_net_won = read_i64(&mut reader)?;
        let retail_net_won = read_i64(&mut reader)?;
        let mut flag_buf = [0u8; 1];
        reader.read_exact(&mut flag_buf)?;
        let flags = flag_buf[0];

        let (program_net_buy_qty, program_net_buy_million_won, program_buy_million_won, program_sell_million_won) =
            if flags & FLAG_HAS_PROGRAM != 0 {
                (Some(read_i64(&mut reader)?), Some(read_i64(&mut reader)?), Some(read_i64(&mut reader)?), Some(read_i64(&mut reader)?))
            } else {
                (None, None, None, None)
            };
        let foreign_est_net_qty = if flags & FLAG_HAS_FOREIGN_EST != 0 { Some(read_i64(&mut reader)?) } else { None };
        let top5_foreign_net_qty = if flags & FLAG_HAS_TOP5_FOREIGN != 0 { Some(read_i64(&mut reader)?) } else { None };

        out.push(MicroMinuteRow {
            symbol,
            minute,
            trades,
            buy_volume,
            sell_volume,
            total_traded_won,
            whale_net_won,
            large_net_won,
            mid_net_won,
            retail_net_won,
            program_net_buy_qty,
            program_net_buy_million_won,
            program_buy_million_won,
            program_sell_million_won,
            foreign_est_net_qty,
            top5_foreign_net_qty,
        });
    }
}

fn read_i32(reader: &mut impl Read) -> io::Result<i32> {
    let mut buf = [0u8; 4];
    reader.read_exact(&mut buf)?;
    Ok(i32::from_le_bytes(buf))
}

fn read_i64(reader: &mut impl Read) -> io::Result<i64> {
    let mut buf = [0u8; 8];
    reader.read_exact(&mut buf)?;
    Ok(i64::from_le_bytes(buf))
}

fn finalize_output_bucket(
    spill_dir: &Path,
    scan_workers: usize,
    tmp_dir: &Path,
    out_bucket: usize,
    output_buckets: usize,
    on_bucket_written: &(impl Fn(usize) -> io::Result<()> + Sync),
) -> io::Result<Option<BucketWriteResult>> {
    let mut rows = Vec::new();
    for worker_id in 0..scan_workers {
        let spill_path = spill_file_path(spill_dir, worker_id, out_bucket);
        read_spill_rows(&spill_path, &mut rows)?;
        let _ = fs::remove_file(&spill_path);
    }
    if rows.is_empty() {
        return Ok(None);
    }
    rows.sort_unstable_by(|left, right| left.symbol.cmp(&right.symbol).then_with(|| left.minute.cmp(&right.minute)));

    let mut stocks = 0usize;
    let mut last_symbol: Option<&str> = None;
    for row in &rows {
        if last_symbol != Some(row.symbol.as_str()) {
            stocks += 1;
            last_symbol = Some(row.symbol.as_str());
        }
    }

    let path = tmp_dir.join(micro_minutes::bucket_file_name(out_bucket));
    let bytes = write_bucket_parquet(&path, &rows, out_bucket, output_buckets)?;
    on_bucket_written(out_bucket)?;
    Ok(Some(BucketWriteResult { stocks, rows: rows.len() as u64, bytes }))
}

fn micro_minutes_schema() -> Arc<Schema> {
    Arc::new(Schema::new(vec![
        Field::new(COL_SYMBOL, DataType::Utf8, false),
        Field::new(COL_MINUTE, DataType::Int32, false),
        Field::new(COL_TRADES, DataType::Int64, false),
        Field::new(COL_BUY_VOLUME, DataType::Int64, false),
        Field::new(COL_SELL_VOLUME, DataType::Int64, false),
        Field::new(COL_TOTAL_TRADED_WON, DataType::Int64, false),
        Field::new(COL_WHALE_NET_WON, DataType::Int64, false),
        Field::new(COL_LARGE_NET_WON, DataType::Int64, false),
        Field::new(COL_MID_NET_WON, DataType::Int64, false),
        Field::new(COL_RETAIL_NET_WON, DataType::Int64, false),
        Field::new(COL_PROGRAM_NET_BUY_QTY, DataType::Int64, true),
        Field::new(COL_PROGRAM_NET_BUY_MILLION_WON, DataType::Int64, true),
        Field::new(COL_PROGRAM_BUY_MILLION_WON, DataType::Int64, true),
        Field::new(COL_PROGRAM_SELL_MILLION_WON, DataType::Int64, true),
        Field::new(COL_FOREIGN_EST_NET_QTY, DataType::Int64, true),
        Field::new(COL_TOP5_FOREIGN_NET_QTY, DataType::Int64, true),
    ]))
}

fn write_bucket_parquet(path: &Path, rows: &[MicroMinuteRow], bucket: usize, buckets: usize) -> io::Result<u64> {
    let schema = micro_minutes_schema();
    let mut properties = WriterProperties::builder()
        .set_compression(Compression::ZSTD(ZstdLevel::try_new(PARQUET_ZSTD_LEVEL).expect("zstd 수준이 맞다")))
        .set_max_row_group_row_count(Some(ROW_GROUP_ROWS))
        .set_key_value_metadata(Some(vec![
            KeyValue::new(METADATA_FORMAT_VERSION.to_owned(), FORMAT_VERSION.to_string()),
            KeyValue::new(METADATA_BUCKET.to_owned(), bucket.to_string()),
            KeyValue::new(METADATA_BUCKETS.to_owned(), buckets.to_string()),
        ]));
    for name in DELTA_ENCODED_COLUMNS {
        let column = ColumnPath::from(name);
        properties = properties
            .set_column_dictionary_enabled(column.clone(), false)
            .set_column_encoding(column, Encoding::DELTA_BINARY_PACKED);
    }

    let file = File::create(path)?;
    let mut writer = ArrowWriter::try_new(file, schema.clone(), Some(properties.build())).map_err(into_io)?;
    for chunk in rows.chunks(ROW_GROUP_ROWS) {
        let batch = build_record_batch(&schema, chunk)?;
        writer.write(&batch).map_err(into_io)?;
        writer.flush().map_err(into_io)?;
    }
    writer.close().map_err(into_io)?;
    File::open(path)?.sync_all()?;
    Ok(fs::metadata(path)?.len())
}

fn build_record_batch(schema: &Arc<Schema>, rows: &[MicroMinuteRow]) -> io::Result<RecordBatch> {
    RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(StringArray::from_iter_values(rows.iter().map(|row| row.symbol.as_str()))),
            Arc::new(Int32Array::from_iter_values(rows.iter().map(|row| row.minute))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.trades))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.buy_volume))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.sell_volume))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.total_traded_won))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.whale_net_won))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.large_net_won))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.mid_net_won))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.retail_net_won))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.program_net_buy_qty))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.program_net_buy_million_won))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.program_buy_million_won))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.program_sell_million_won))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.foreign_est_net_qty))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.top5_foreign_net_qty))),
        ],
    )
    .map_err(into_io)
}

fn scan_trades_file(path: &Path, bounds: &DayBounds, stocks: &mut BTreeMap<String, StockMinuteSlots>) -> io::Result<()> {
    let reader = projected_reader(path, &[SYMBOL_COLUMN, RECV_MS_COLUMN, "f20", "f10", "f15", "f15_plus"])?;
    for batch in reader {
        let batch = batch.map_err(into_io)?;
        let Some(symbols) = string_col(&batch, SYMBOL_COLUMN) else { continue };
        let Some(recvs) = int64_col(&batch, RECV_MS_COLUMN) else { continue };
        let Some(times) = string_col(&batch, "f20") else { continue };
        let Some(prices) = int64_col(&batch, "f10") else { continue };
        let Some(qtys) = int64_col(&batch, "f15") else { continue };
        let plus_col = bool_col(&batch, "f15_plus");

        for row in 0..batch.num_rows() {
            if symbols.is_null(row) || recvs.is_null(row) || times.is_null(row) || prices.is_null(row) || qtys.is_null(row) {
                continue;
            }
            if !bounds.contains_ms(recvs.value(row)) {
                continue;
            }
            let Some(code) = parse_combined_stock_code(symbols.value(row)) else { continue };
            let price_won = prices.value(row).unsigned_abs();
            if price_won == 0 {
                continue;
            }
            let signed_qty = qtys.value(row);
            if signed_qty == 0 {
                continue;
            }
            let has_plus = plus_col.is_some_and(|col| !col.is_null(row) && col.value(row));
            let side = if has_plus {
                if signed_qty < 0 {
                    continue;
                }
                Some(TradeSide::Buy)
            } else if signed_qty < 0 {
                Some(TradeSide::Sell)
            } else {
                None
            };
            let Some(hhmmss) = parse_hhmmss(times.value(row)) else { continue };
            let minute_idx = bounds.minute_from_hhmmss(hhmmss);
            let abs_qty = signed_qty.unsigned_abs();
            let value_won = price_won.saturating_mul(abs_qty);

            let stock = stock_slots_mut(stocks, code);
            let slot = &mut stock.minutes[minute_idx].tick;
            if let Some(side) = side {
                let signed_won = match side {
                    TradeSide::Buy => {
                        slot.buy_vol = slot.buy_vol.saturating_add(abs_qty);
                        i128::from(value_won)
                    }
                    TradeSide::Sell => {
                        slot.sell_vol = slot.sell_vol.saturating_add(abs_qty);
                        -i128::from(value_won)
                    }
                };
                match classify_tick_tier(value_won) {
                    TickTier::Whale => slot.whale_won += signed_won,
                    TickTier::Large => slot.large_won += signed_won,
                    TickTier::Mid => slot.mid_won += signed_won,
                    TickTier::Retail => slot.retail_won += signed_won,
                }
            }
            slot.total_traded_won += u128::from(value_won);
            slot.tick_count = slot.tick_count.saturating_add(1);
        }
    }
    Ok(())
}

fn scan_programs_file(path: &Path, bounds: &DayBounds, stocks: &mut BTreeMap<String, StockMinuteSlots>) -> io::Result<()> {
    let reader = projected_reader(path, &[SYMBOL_COLUMN, RECV_MS_COLUMN, "f20", "f204", "f208", "f210", "f212"])?;
    for batch in reader {
        let batch = batch.map_err(into_io)?;
        let Some(symbols) = string_col(&batch, SYMBOL_COLUMN) else { continue };
        let Some(recvs) = int64_col(&batch, RECV_MS_COLUMN) else { continue };
        let Some(times) = string_col(&batch, "f20") else { continue };
        let sell_col = int64_col(&batch, "f204");
        let buy_col = int64_col(&batch, "f208");
        let net_qty_col = int64_col(&batch, "f210");
        let net_amt_col = int64_col(&batch, "f212");

        for row in 0..batch.num_rows() {
            if symbols.is_null(row) || recvs.is_null(row) || times.is_null(row) {
                continue;
            }
            if !bounds.contains_ms(recvs.value(row)) {
                continue;
            }
            let Some(code) = parse_combined_stock_code(symbols.value(row)) else { continue };
            let Some(hhmmss) = parse_hhmmss(times.value(row)) else { continue };
            let minute_idx = bounds.minute_from_hhmmss(hhmmss);
            let stock = stock_slots_mut(stocks, code);
            stock.minutes[minute_idx].program = Some(ProgramSlot {
                net_buy_qty: optional_i64(net_qty_col, row).unwrap_or(0),
                net_buy_amount_million_won: optional_i64(net_amt_col, row).unwrap_or(0),
                buy_amount_million_won: optional_i64(buy_col, row).map_or(0, i64::unsigned_abs),
                sell_amount_million_won: optional_i64(sell_col, row).map_or(0, i64::unsigned_abs),
            });
        }
    }
    Ok(())
}

fn scan_brokers_file(path: &Path, bounds: &DayBounds, stocks: &mut BTreeMap<String, StockMinuteSlots>) -> io::Result<()> {
    let mut columns = Vec::with_capacity(3 + BROKER_RANKS * 6);
    columns.push(SYMBOL_COLUMN);
    columns.push(RECV_MS_COLUMN);
    columns.push("f267");
    columns.extend_from_slice(&SELL_NAME_COLS);
    columns.extend_from_slice(&SELL_CODE_COLS);
    columns.extend_from_slice(&SELL_QTY_COLS);
    columns.extend_from_slice(&BUY_NAME_COLS);
    columns.extend_from_slice(&BUY_CODE_COLS);
    columns.extend_from_slice(&BUY_QTY_COLS);

    let reader = projected_reader(path, &columns)?;
    for batch in reader {
        let batch = batch.map_err(into_io)?;
        let Some(symbols) = string_col(&batch, SYMBOL_COLUMN) else { continue };
        let Some(recvs) = int64_col(&batch, RECV_MS_COLUMN) else { continue };
        let foreign_col = int64_col(&batch, "f267");
        let sell_names: [Option<&StringArray>; BROKER_RANKS] = std::array::from_fn(|i| string_col(&batch, SELL_NAME_COLS[i]));
        let sell_codes: [Option<&StringArray>; BROKER_RANKS] = std::array::from_fn(|i| string_col(&batch, SELL_CODE_COLS[i]));
        let sell_qtys: [Option<&Int64Array>; BROKER_RANKS] = std::array::from_fn(|i| int64_col(&batch, SELL_QTY_COLS[i]));
        let buy_names: [Option<&StringArray>; BROKER_RANKS] = std::array::from_fn(|i| string_col(&batch, BUY_NAME_COLS[i]));
        let buy_codes: [Option<&StringArray>; BROKER_RANKS] = std::array::from_fn(|i| string_col(&batch, BUY_CODE_COLS[i]));
        let buy_qtys: [Option<&Int64Array>; BROKER_RANKS] = std::array::from_fn(|i| int64_col(&batch, BUY_QTY_COLS[i]));

        for row in 0..batch.num_rows() {
            if symbols.is_null(row) || recvs.is_null(row) {
                continue;
            }
            let recv_ms = recvs.value(row);
            if !bounds.contains_ms(recv_ms) {
                continue;
            }
            let Some(code) = parse_combined_stock_code(symbols.value(row)) else { continue };
            let Some(minute_idx) = bounds.minute_from_recv_ms(recv_ms) else { continue };

            let foreign_est = optional_i64(foreign_col, row);
            let buy_sum = sum_foreign_broker_side(&buy_codes, &buy_names, &buy_qtys, row);
            let sell_sum = sum_foreign_broker_side(&sell_codes, &sell_names, &sell_qtys, row);
            let top5_net = clamp_i128_to_i64(buy_sum - sell_sum);

            let stock = stock_slots_mut(stocks, code);
            let prev_est = stock.minutes[minute_idx].broker.and_then(|broker| broker.foreign_est_net_qty);
            stock.minutes[minute_idx].broker = Some(BrokerSlot {
                foreign_est_net_qty: foreign_est.or(prev_est),
                top5_foreign_net_qty: top5_net,
            });
        }
    }
    Ok(())
}

fn sum_foreign_broker_side(
    codes: &[Option<&StringArray>; BROKER_RANKS],
    names: &[Option<&StringArray>; BROKER_RANKS],
    qtys: &[Option<&Int64Array>; BROKER_RANKS],
    row: usize,
) -> i128 {
    let mut sum = 0i128;
    for rank in 0..BROKER_RANKS {
        let code = optional_str(codes[rank], row).map(str::trim).unwrap_or_default();
        let name = optional_str(names[rank], row).map(str::trim).unwrap_or_default();
        if code.is_empty() || name.is_empty() || !is_foreign_broker_name(name) {
            continue;
        }
        let qty = optional_i64(qtys[rank], row).map_or(0, i64::unsigned_abs);
        sum += i128::from(qty);
    }
    sum
}

fn stock_slots_mut<'a>(stocks: &'a mut BTreeMap<String, StockMinuteSlots>, code: &str) -> &'a mut StockMinuteSlots {
    if !stocks.contains_key(code) {
        stocks.insert(code.to_owned(), StockMinuteSlots::new());
    }
    stocks.get_mut(code).expect("방금 넣은 종목 슬롯이 있다")
}

fn parse_combined_stock_code(raw: &str) -> Option<&str> {
    raw.strip_suffix(STOCK_ITEM_SUFFIX).filter(|code| StockCode::parse(code).is_ok())
}

fn parse_hhmmss(raw: &str) -> Option<TimeOfDay> {
    let text = raw.trim();
    if text.len() != 6 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    TimeOfDay::hms(text[0..2].parse().ok()?, text[2..4].parse().ok()?, text[4..6].parse().ok()?)
}

fn projected_reader(path: &Path, names: &[&str]) -> io::Result<parquet::arrow::arrow_reader::ParquetRecordBatchReader> {
    let builder = ParquetRecordBatchReaderBuilder::try_new(File::open(path)?).map_err(into_io)?;
    let schema = builder.schema();
    let mut roots = Vec::with_capacity(names.len());
    for name in names {
        if let Ok(index) = schema.index_of(name) {
            roots.push(index);
        }
    }
    let mask = ProjectionMask::roots(builder.parquet_schema(), roots);
    builder.with_projection(mask).with_batch_size(BATCH_ROWS).build().map_err(into_io)
}

fn string_col<'a>(batch: &'a RecordBatch, name: &str) -> Option<&'a StringArray> {
    batch.column_by_name(name).and_then(|column| column.as_any().downcast_ref::<StringArray>())
}

fn int64_col<'a>(batch: &'a RecordBatch, name: &str) -> Option<&'a Int64Array> {
    batch.column_by_name(name).and_then(|column| column.as_any().downcast_ref::<Int64Array>())
}

fn bool_col<'a>(batch: &'a RecordBatch, name: &str) -> Option<&'a BooleanArray> {
    batch.column_by_name(name).and_then(|column| column.as_any().downcast_ref::<BooleanArray>())
}

fn optional_i64(array: Option<&Int64Array>, row: usize) -> Option<i64> {
    array.filter(|values| !values.is_null(row)).map(|values| values.value(row))
}

fn optional_str(array: Option<&StringArray>, row: usize) -> Option<&str> {
    array.filter(|values| !values.is_null(row)).map(|values| values.value(row))
}

fn clamp_i128_to_i64(value: i128) -> i64 {
    value.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64
}

fn clamp_u128_to_i64(value: u128) -> i64 {
    value.min(i64::MAX as u128) as i64
}

fn clamp_u64_to_i64(value: u64) -> i64 {
    value.min(i64::MAX as u64) as i64
}

fn remove_leftover_replaced(root: &Path, date_text: &str) {
    let Ok(entries) = fs::read_dir(root) else { return };
    let prefix = format!("{date_text}{REPLACED_SUFFIX}");
    for entry in entries.flatten() {
        if entry.file_name().to_str().is_some_and(|name| name.starts_with(&prefix)) {
            let _ = remove_if_exists(&entry.path());
        }
    }
}

fn remove_if_exists(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if metadata.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs::{self, File};
    use std::path::Path;

    use arrow_array::{Array, Int32Array, Int64Array, StringArray};
    use domain::{KstDate, KstTime, StockCode, TimeOfDay};
    use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
    use parquet::basic::{Compression, Encoding};
    use parquet::file::reader::{FileReader, SerializedFileReader};
    use serde_json::{Map, json};
    use server::collected::Collected;
    use server::collected_store::CollectedStore;
    use server::micro_series::{
        BrokerMinuteBucket, ProgramMinuteBucket, TickMinuteBucket, bucket_brokers_by_minute, bucket_program_by_minute, bucket_ticks_by_minute,
    };
    use server::shared_data::{CollectorPaths, daily_micro_path, micro_minutes};
    use tempfile::tempdir;

    use super::*;
    use crate::calendar::Day;
    use crate::finalize::{Options, finalize_day_with_shared, write_store};
    use crate::keys::KeyRole;
    use crate::plan::{InputSummary, KeyShare, MARKET_TYPES, PlanFile, write_plan};
    use crate::protocol::KeyName;
    use crate::raw_write::{RawLine, RawWriter};

    const DATE_1: u32 = 20_261_124;
    const DATE_2: u32 = 20_261_125;
    const DATE_3: u32 = 20_261_126;
    const FULL_STOCK: &str = "005930";
    const TRADE_ONLY_STOCK: &str = "000660";
    const SILENT_STOCK: &str = "035420";

    fn at_ms(date: u32, hour: u32, minute: u32, second: i64) -> i64 {
        Day::from_yyyymmdd(date).unwrap().unix_ms_at_kst(hour, minute) + second * 1000
    }

    fn key(name: &str) -> KeyName {
        KeyName::parse(name).unwrap()
    }

    fn write_day_plan(data: &Path, date: u32, stocks: &[&str]) {
        let plan = PlanFile {
            format_version: 1,
            date,
            created_at: "2026-11-24T07:35:00+09:00".to_owned(),
            input: InputSummary { active_keys: 1, universe_replaced: None },
            keys: vec![KeyShare {
                name: key("collect-01"),
                role: KeyRole::Collecting,
                app_key_hash: "hash-collect-01".to_owned(),
                stocks: stocks.iter().map(|code| (*code).to_owned()).collect(),
                market_types: MARKET_TYPES.to_vec(),
                rest_jobs: Vec::new(),
                load: 0,
            }],
            excluded: Vec::new(),
            unregistered: Vec::new(),
            alerts: Vec::new(),
        };
        write_plan(data, &plan).unwrap();
    }

    fn trade_frame(item: &str, hhmmss: &str, price: &str, qty: &str) -> String {
        json!({
            "trnm": "REAL",
            "data": [{
                "type": "0B",
                "item": item,
                "values": {"20": hhmmss, "10": price, "15": qty}
            }]
        })
        .to_string()
    }

    fn program_frame(item: &str, hhmmss: &str, sell_m: i64, buy_m: i64, net_qty: i64, net_m: i64) -> String {
        json!({
            "trnm": "REAL",
            "data": [{
                "type": "0w",
                "item": item,
                "values": {
                    "20": hhmmss,
                    "204": sell_m.to_string(),
                    "208": buy_m.to_string(),
                    "210": net_qty.to_string(),
                    "212": net_m.to_string()
                }
            }]
        })
        .to_string()
    }

    fn broker_frame(
        item: &str,
        foreign_est: Option<i64>,
        sells: &[(&str, &str, i64)],
        buys: &[(&str, &str, i64)],
    ) -> String {
        let mut values = Map::new();
        if let Some(est) = foreign_est {
            values.insert("267".to_owned(), json!(est.to_string()));
        }
        for (idx, &(code, name, qty)) in sells.iter().enumerate() {
            let rank = idx + 1;
            values.insert((145 + rank).to_string(), json!(code));
            values.insert((140 + rank).to_string(), json!(name));
            values.insert((160 + rank).to_string(), json!(qty.to_string()));
        }
        for (idx, &(code, name, qty)) in buys.iter().enumerate() {
            let rank = idx + 1;
            values.insert((155 + rank).to_string(), json!(code));
            values.insert((150 + rank).to_string(), json!(name));
            values.insert((170 + rank).to_string(), json!(qty.to_string()));
        }
        json!({
            "trnm": "REAL",
            "data": [{
                "type": "0F",
                "item": item,
                "values": values
            }]
        })
        .to_string()
    }

    fn emit_synthetic_day(data: &Path, date: u32) {
        write_day_plan(data, date, &[FULL_STOCK, TRADE_ONLY_STOCK, SILENT_STOCK]);
        let mut writer = RawWriter::for_key(data, key("collect-01"));
        let mut emit = |recv_ms: i64, text: String| writer.write(&RawLine::Frame { recv_ms, text: &text }).unwrap();

        emit(at_ms(date, 9, 0, 0), json!({"trnm": "LOGIN", "return_code": 0}).to_string());

        emit(at_ms(date, 9, 0, 5), trade_frame(&format!("{FULL_STOCK}_AL"), "090005", "+100000", "+1500"));
        emit(at_ms(date, 9, 0, 12), trade_frame(&format!("{FULL_STOCK}_AL"), "090012", "-100000", "-400"));
        emit(at_ms(date, 9, 0, 20), trade_frame(&format!("{FULL_STOCK}_AL"), "090020", "+100000", "100"));
        emit(at_ms(date, 9, 1, 10), trade_frame(&format!("{FULL_STOCK}_AL"), "090110", "+100000", "+60"));
        emit(at_ms(date, 9, 1, 25), trade_frame(&format!("{FULL_STOCK}_AL"), "090125", "-100000", "-20"));
        emit(at_ms(date, 20, 0, 3), trade_frame(&format!("{FULL_STOCK}_AL"), "200003", "+100000", "+1200"));
        emit(at_ms(date, 9, 0, 30), trade_frame(&format!("{FULL_STOCK}_NX"), "090030", "+100000", "+5000"));
        emit(at_ms(date, 0, 0, 0) - 5_000, trade_frame(&format!("{FULL_STOCK}_AL"), "090001", "+100000", "+9999"));

        emit(at_ms(date, 9, 0, 10), program_frame(&format!("{FULL_STOCK}_AL"), "090010", 10, 25, 150, 15));
        emit(at_ms(date, 9, 0, 50), program_frame(&format!("{FULL_STOCK}_AL"), "090050", 30, 80, 500, 48));
        emit(at_ms(date, 9, 3, 15), program_frame(&format!("{FULL_STOCK}_AL"), "090315", 90, 40, -500, -52));
        emit(at_ms(date, 20, 0, 5), program_frame(&format!("{FULL_STOCK}_AL"), "200005", 100, 120, 200, 20));

        emit(
            at_ms(date, 9, 0, 15),
            broker_frame(
                &format!("{FULL_STOCK}_AL"),
                Some(1_200),
                &[("036", "모간스탠리", 300), ("001", "미래에셋", 500)],
                &[("033", "JP모간", 900), ("", "골드만삭스", 700)],
            ),
        );
        emit(
            at_ms(date, 9, 0, 45),
            broker_frame(
                &format!("{FULL_STOCK}_AL"),
                None,
                &[("036", "모간스탠리", 400)],
                &[("033", "JP모간", 1_100), ("042", "UBS", 200)],
            ),
        );
        emit(
            at_ms(date, 9, 5, 10),
            broker_frame(
                &format!("{FULL_STOCK}_AL"),
                None,
                &[("001", "미래에셋", 100)],
                &[("002", "키움증권", 200)],
            ),
        );
        emit(
            at_ms(date, 20, 0, 4),
            broker_frame(
                &format!("{FULL_STOCK}_AL"),
                Some(-450),
                &[("044", "골드만삭스", 800)],
                &[("033", "JP모간", 300)],
            ),
        );

        emit(at_ms(date, 9, 0, 3), trade_frame(&format!("{TRADE_ONLY_STOCK}_AL"), "090003", "+50000", "+2500"));
        emit(at_ms(date, 9, 0, 30), trade_frame(&format!("{TRADE_ONLY_STOCK}_AL"), "090030", "-50000", "-700"));
        emit(at_ms(date, 9, 2, 10), trade_frame(&format!("{TRADE_ONLY_STOCK}_AL"), "090210", "+50000", "+120"));
        emit(at_ms(date, 9, 2, 40), trade_frame(&format!("{TRADE_ONLY_STOCK}_AL"), "090240", "-50000", "-50"));
        emit(at_ms(date, 9, 2, 55), trade_frame(&format!("{TRADE_ONLY_STOCK}_AL"), "090255", "+50000", "40"));
        emit(at_ms(date, 20, 0, 6), trade_frame(&format!("{TRADE_ONLY_STOCK}_AL"), "200006", "+50000", "+200"));

        writer.close().unwrap();
    }

    fn read_summary_file(path: &Path) -> Vec<MicroMinuteRow> {
        let reader = ParquetRecordBatchReaderBuilder::try_new(File::open(path).unwrap()).unwrap().build().unwrap();
        let mut out = Vec::new();
        for batch in reader {
            let batch = batch.unwrap();
            let symbols = batch.column_by_name(COL_SYMBOL).unwrap().as_any().downcast_ref::<StringArray>().unwrap();
            let minutes = batch.column_by_name(COL_MINUTE).unwrap().as_any().downcast_ref::<Int32Array>().unwrap();
            let trades = batch.column_by_name(COL_TRADES).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let buy_vol = batch.column_by_name(COL_BUY_VOLUME).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let sell_vol = batch.column_by_name(COL_SELL_VOLUME).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let total_won = batch.column_by_name(COL_TOTAL_TRADED_WON).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let whale = batch.column_by_name(COL_WHALE_NET_WON).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let large = batch.column_by_name(COL_LARGE_NET_WON).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let mid = batch.column_by_name(COL_MID_NET_WON).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let retail = batch.column_by_name(COL_RETAIL_NET_WON).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let prog_qty = batch.column_by_name(COL_PROGRAM_NET_BUY_QTY).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let prog_net = batch.column_by_name(COL_PROGRAM_NET_BUY_MILLION_WON).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let prog_buy = batch.column_by_name(COL_PROGRAM_BUY_MILLION_WON).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let prog_sell = batch.column_by_name(COL_PROGRAM_SELL_MILLION_WON).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let foreign_est = batch.column_by_name(COL_FOREIGN_EST_NET_QTY).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();
            let top5_foreign = batch.column_by_name(COL_TOP5_FOREIGN_NET_QTY).unwrap().as_any().downcast_ref::<Int64Array>().unwrap();

            for row in 0..batch.num_rows() {
                out.push(MicroMinuteRow {
                    symbol: symbols.value(row).to_owned(),
                    minute: minutes.value(row),
                    trades: trades.value(row),
                    buy_volume: buy_vol.value(row),
                    sell_volume: sell_vol.value(row),
                    total_traded_won: total_won.value(row),
                    whale_net_won: whale.value(row),
                    large_net_won: large.value(row),
                    mid_net_won: mid.value(row),
                    retail_net_won: retail.value(row),
                    program_net_buy_qty: (!prog_qty.is_null(row)).then(|| prog_qty.value(row)),
                    program_net_buy_million_won: (!prog_net.is_null(row)).then(|| prog_net.value(row)),
                    program_buy_million_won: (!prog_buy.is_null(row)).then(|| prog_buy.value(row)),
                    program_sell_million_won: (!prog_sell.is_null(row)).then(|| prog_sell.value(row)),
                    foreign_est_net_qty: (!foreign_est.is_null(row)).then(|| foreign_est.value(row)),
                    top5_foreign_net_qty: (!top5_foreign.is_null(row)).then(|| top5_foreign.value(row)),
                });
            }
        }
        out
    }

    fn summary_to_buckets(
        date: KstDate,
        rows: &[MicroMinuteRow],
    ) -> (Vec<TickMinuteBucket>, Vec<ProgramMinuteBucket>, Vec<BrokerMinuteBucket>) {
        let day_start = KstTime::from_kst_civil(date, TimeOfDay::MIDNIGHT).unix();
        let mut ticks = Vec::new();
        let mut programs = Vec::new();
        let mut brokers = Vec::new();
        for row in rows {
            let minute_unix = day_start + i64::from(row.minute) * 60;
            if row.trades > 0 {
                ticks.push(TickMinuteBucket {
                    minute_unix,
                    whale_won: i128::from(row.whale_net_won),
                    large_won: i128::from(row.large_net_won),
                    mid_won: i128::from(row.mid_net_won),
                    retail_won: i128::from(row.retail_net_won),
                    total_traded_won: row.total_traded_won as u128,
                    tick_count: row.trades as u64,
                    buy_vol: row.buy_volume as u64,
                    sell_vol: row.sell_volume as u64,
                });
            }
            if let (Some(net_qty), Some(net_amt), Some(buy_amt), Some(sell_amt)) = (
                row.program_net_buy_qty,
                row.program_net_buy_million_won,
                row.program_buy_million_won,
                row.program_sell_million_won,
            ) {
                programs.push(ProgramMinuteBucket {
                    minute_unix,
                    net_buy_amount_million_won: net_amt,
                    net_buy_qty: net_qty,
                    buy_amount_million_won: buy_amt as u64,
                    sell_amount_million_won: sell_amt as u64,
                });
            }
            if let Some(top5) = row.top5_foreign_net_qty {
                brokers.push(BrokerMinuteBucket {
                    minute_unix,
                    foreign_est_net_qty: row.foreign_est_net_qty,
                    top5_foreign_net_qty: top5,
                });
            }
        }
        (ticks, programs, brokers)
    }

    fn snapshot_dir_bytes(dir: &Path) -> BTreeMap<String, Vec<u8>> {
        let mut files = BTreeMap::new();
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().to_string_lossy().into_owned();
            files.insert(name, fs::read(entry.path()).unwrap());
        }
        files
    }

    #[test]
    fn micro_minutes_matches_server_bucketing_and_contract() {
        let dir = tempdir().unwrap();
        let data = dir.path().join("data");
        let shared = dir.path().join("shared");
        fs::create_dir_all(&data).unwrap();
        emit_synthetic_day(&data, DATE_1);

        let options = Options {
            data_dir: data.clone(),
            date: DATE_1,
            threads: 2,
            buckets: micro_minutes::DEFAULT_BUCKETS,
            verify_only: false,
            spill_budget_bytes: 1 << 20,
        };
        let verify = finalize_day_with_shared(&options, &shared).unwrap();
        assert!(verify.passed);

        let date_str = DATE_1.to_string();
        let day_dir = micro_minutes::day_dir(&shared, &date_str);
        assert!(day_dir.is_dir());

        let mut all_rows: BTreeMap<String, Vec<MicroMinuteRow>> = BTreeMap::new();
        let mut file_count = 0usize;
        for entry in fs::read_dir(&day_dir).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().to_string_lossy().into_owned();
            assert!(name.ends_with(".parquet"));
            let bucket: usize = name.strip_suffix(".parquet").unwrap().parse().unwrap();
            file_count += 1;

            let reader = SerializedFileReader::new(File::open(entry.path()).unwrap()).unwrap();
            let file_meta = reader.metadata().file_metadata();
            let kv: BTreeMap<String, String> = file_meta
                .key_value_metadata()
                .unwrap()
                .iter()
                .filter_map(|item| item.value.as_ref().map(|v| (item.key.clone(), v.clone())))
                .collect();
            assert_eq!(kv.get(METADATA_FORMAT_VERSION).map(String::as_str), Some("1"));
            assert_eq!(kv.get(METADATA_BUCKET).map(String::as_str), Some(bucket.to_string().as_str()));
            assert_eq!(kv.get(METADATA_BUCKETS).map(String::as_str), Some("64"));

            for rg in 0..reader.metadata().num_row_groups() {
                let row_group = reader.metadata().row_group(rg);
                for col_idx in 0..row_group.num_columns() {
                    let col_meta = row_group.column(col_idx);
                    assert!(matches!(col_meta.compression(), Compression::ZSTD(_)));
                    let col_name = col_meta.column_descr().name();
                    if DELTA_ENCODED_COLUMNS.contains(&col_name) {
                        assert!(
                            col_meta.encodings().any(|enc| enc == Encoding::DELTA_BINARY_PACKED),
                            "column {col_name} missing DELTA_BINARY_PACKED"
                        );
                    }
                }
            }

            let rows = read_summary_file(&entry.path());
            assert!(!rows.is_empty());
            for pair in rows.windows(2) {
                assert!(
                    (pair[0].symbol.as_str(), pair[0].minute) < (pair[1].symbol.as_str(), pair[1].minute),
                    "rows not strictly sorted by (symbol, minute)"
                );
            }
            for row in rows {
                assert_eq!(micro_minutes::bucket_of(&row.symbol, micro_minutes::DEFAULT_BUCKETS), bucket);
                all_rows.entry(row.symbol.clone()).or_default().push(row);
            }
        }
        assert!(file_count >= 1);
        assert!(all_rows.contains_key(FULL_STOCK));
        assert!(all_rows.contains_key(TRADE_ONLY_STOCK));
        assert!(!all_rows.contains_key(SILENT_STOCK));

        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let collected = Collected::new(CollectedStore::new());
        let paths = CollectorPaths::new(Some(data.clone()), Some(shared.clone()));
        let kst_date = KstDate::parse_yyyymmdd(&date_str).unwrap();
        let now = KstTime::from_kst_civil(kst_date, TimeOfDay::hms(21, 0, 0).unwrap());

        for code in [FULL_STOCK, TRADE_ONLY_STOCK, SILENT_STOCK] {
            let stock = StockCode::parse(code).unwrap();
            let (raw_ticks, raw_programs, raw_brokers) = runtime.block_on(async {
                let ticks = collected.ticks_day(paths.clone(), stock, kst_date, &date_str, None, now).await.unwrap();
                let programs = collected.program_day(paths.clone(), stock, kst_date, &date_str, None, now).await.unwrap();
                let brokers = collected.broker_day(paths.clone(), stock, kst_date, &date_str, None, now).await.unwrap();
                (ticks.snapshots, programs.snapshots, brokers.snapshots)
            });
            let expected_ticks = bucket_ticks_by_minute(kst_date, &raw_ticks);
            let expected_programs = bucket_program_by_minute(kst_date, &raw_programs);
            let expected_brokers = bucket_brokers_by_minute(kst_date, &raw_brokers);

            let actual_rows = all_rows.get(code).map(Vec::as_slice).unwrap_or(&[]);
            let (actual_ticks, actual_programs, actual_brokers) = summary_to_buckets(kst_date, actual_rows);

            assert_eq!(actual_ticks, expected_ticks, "tick buckets mismatch for {code}");
            assert_eq!(actual_programs, expected_programs, "program buckets mismatch for {code}");
            assert_eq!(actual_brokers, expected_brokers, "broker buckets mismatch for {code}");
        }
    }

    #[test]
    fn micro_minutes_write_is_idempotent_and_preserves_old_dir_on_failure() {
        let dir = tempdir().unwrap();
        let data = dir.path().join("data");
        let shared = dir.path().join("shared");
        fs::create_dir_all(&data).unwrap();
        emit_synthetic_day(&data, DATE_1);

        let options = Options {
            data_dir: data.clone(),
            date: DATE_1,
            threads: 2,
            buckets: 8,
            verify_only: false,
            spill_budget_bytes: 1 << 20,
        };
        let verify = finalize_day_with_shared(&options, &shared).unwrap();
        assert!(verify.passed);

        let day_dir = micro_minutes::day_dir(&shared, &DATE_1.to_string());
        let first_snapshot = snapshot_dir_bytes(&day_dir);

        let second = write_micro_minutes(&data, &shared, DATE_1, 2, 8).unwrap();
        assert_eq!(second.dir, day_dir);
        let second_snapshot = snapshot_dir_bytes(&day_dir);
        assert_eq!(first_snapshot, second_snapshot);

        let sentinel = day_dir.join("sentinel.keep");
        fs::write(&sentinel, b"old-version").unwrap();
        let failure = write_micro_minutes_with_hook(&data, &shared, DATE_1, 1, 8, |_| {
            Err(io::Error::other("injected write failure"))
        });
        assert!(failure.is_err());
        assert_eq!(fs::read(&sentinel).unwrap(), b"old-version");
        assert!(!micro_minutes::day_dir(&shared, &format!("{DATE_1}.tmp")).exists());
    }

    #[test]
    fn backfill_respects_complete_json_range_and_overwrite_flag() {
        let dir = tempdir().unwrap();
        let data = dir.path().join("data");
        let shared = dir.path().join("shared");
        fs::create_dir_all(&data).unwrap();

        for date in [DATE_1, DATE_2, DATE_3] {
            emit_synthetic_day(&data, date);
        }

        for date in [DATE_1, DATE_3] {
            let options = Options {
                data_dir: data.clone(),
                date,
                threads: 2,
                buckets: 8,
                verify_only: false,
                spill_budget_bytes: 1 << 20,
            };
            assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);
        }
        let unsealed = Options {
            data_dir: data.clone(),
            date: DATE_2,
            threads: 2,
            buckets: 8,
            verify_only: false,
            spill_budget_bytes: 1 << 20,
        };
        let written = write_store(&unsealed).unwrap();
        fs::rename(&written.store_dir, store_dir(&data, DATE_2)).unwrap();

        fs::remove_dir_all(micro_minutes::day_dir(&shared, &DATE_1.to_string())).unwrap();
        let sentinel = micro_minutes::day_dir(&shared, &DATE_3.to_string()).join("keep.marker");
        fs::write(&sentinel, b"existing").unwrap();

        let range_opts = MicroMinutesRangeOptions {
            data_dir: data.clone(),
            shared_dir: shared.clone(),
            from: DATE_1,
            to: DATE_3,
            threads: 2,
            buckets: 8,
            overwrite: false,
        };
        let first = backfill_micro_minutes(&range_opts).unwrap();
        assert_eq!(first.written.iter().map(|r| r.date).collect::<Vec<_>>(), vec![DATE_1]);
        assert_eq!(first.skipped, vec![DATE_3]);
        assert!(first.failed.is_empty());
        assert!(!micro_minutes::day_dir(&shared, &DATE_2.to_string()).exists());
        assert!(sentinel.is_file());

        let overwrite_opts = MicroMinutesRangeOptions { overwrite: true, ..range_opts };
        let second = backfill_micro_minutes(&overwrite_opts).unwrap();
        assert_eq!(second.written.iter().map(|r| r.date).collect::<Vec<_>>(), vec![DATE_1, DATE_3]);
        assert!(second.skipped.is_empty());
        assert!(second.failed.is_empty());
        assert!(!sentinel.exists());
    }

    #[test]
    fn finalize_day_with_shared_succeeds_when_micro_minutes_write_fails() {
        let dir = tempdir().unwrap();
        let data = dir.path().join("data");
        let shared = dir.path().join("shared");
        fs::create_dir_all(&shared).unwrap();
        fs::write(micro_minutes::root_dir(&shared), b"not-a-directory").unwrap();
        emit_synthetic_day(&data, DATE_1);

        let options = Options {
            data_dir: data.clone(),
            date: DATE_1,
            threads: 2,
            buckets: 8,
            verify_only: false,
            spill_budget_bytes: 1 << 20,
        };
        let report = finalize_day_with_shared(&options, &shared).unwrap();
        assert!(report.passed);
        assert!(store_dir(&data, DATE_1).join(COMPLETE_FILE_NAME).is_file());
        assert!(daily_micro_path(&shared, DATE_1).is_file());
    }

    #[test]
    fn synthetic_full_day_summary_size_stays_compact() {
        let dir = tempdir().unwrap();
        let data = dir.path().join("data");
        let shared = dir.path().join("shared");
        fs::create_dir_all(&data).unwrap();

        let stock_count = 30usize;
        let minutes_per_stock = 380usize;
        let codes: Vec<String> = (0..stock_count).map(|idx| format!("{:06}", 10_000 + idx)).collect();
        let code_refs: Vec<&str> = codes.iter().map(String::as_str).collect();
        write_day_plan(&data, DATE_1, &code_refs);

        let mut writer = RawWriter::for_key(&data, key("collect-01"));
        let base_ms = at_ms(DATE_1, 9, 0, 0);
        for (stock_idx, code) in codes.iter().enumerate() {
            let item = format!("{code}_AL");
            let base_price = 20_000 + (stock_idx as i64) * 500;
            for m in 0..minutes_per_stock {
                let total_min = 9 * 60 + m;
                let hh = total_min / 60;
                let mm = total_min % 60;
                let hhmmss = format!("{hh:02}{mm:02}15");
                let recv_ms = base_ms + (m as i64) * 60_000 + 15_000;
                let price = base_price + ((m % 7) as i64 - 3) * 100;
                let qty = if m % 2 == 0 { format!("+{}", 50 + (m % 20)) } else { format!("-{}", 40 + (m % 15)) };
                writer.write(&RawLine::Frame { recv_ms, text: &trade_frame(&item, &hhmmss, &format!("+{price}"), &qty) }).unwrap();
                let sell_m = (m as i64) * 2 + 10;
                let buy_m = (m as i64) * 3 + 15;
                let net_qty = (m as i64) * 100 - 500;
                let net_m = buy_m - sell_m;
                writer.write(&RawLine::Frame { recv_ms: recv_ms + 1_000, text: &program_frame(&item, &hhmmss, sell_m, buy_m, net_qty, net_m) }).unwrap();
                writer
                    .write(&RawLine::Frame {
                        recv_ms: recv_ms + 2_000,
                        text: &broker_frame(
                            &item,
                            Some((m as i64) * 50 - 200),
                            &[("036", "모간스탠리", (m as i64) * 10 + 100)],
                            &[("033", "JP모간", (m as i64) * 12 + 150)],
                        ),
                    })
                    .unwrap();
            }
        }
        writer.close().unwrap();

        let options = Options {
            data_dir: data.clone(),
            date: DATE_1,
            threads: 2,
            buckets: micro_minutes::DEFAULT_BUCKETS,
            verify_only: false,
            spill_budget_bytes: 8 << 20,
        };
        let verify = finalize_day_with_shared(&options, &shared).unwrap();
        assert!(verify.passed);

        let report = write_micro_minutes(&data, &shared, DATE_1, 2, micro_minutes::DEFAULT_BUCKETS).unwrap();
        assert_eq!(report.stocks, stock_count);
        assert_eq!(report.rows, (stock_count * minutes_per_stock) as u64);
        let bytes_per_stock = report.bytes / stock_count as u64;
        println!(
            "micro-minutes synthetic size: stocks={}, rows={}, files={}, total_bytes={}, bytes_per_stock={}, projected_1900_mb={:.2}",
            report.stocks,
            report.rows,
            report.files,
            report.bytes,
            bytes_per_stock,
            (bytes_per_stock as f64 * 1900.0) / (1024.0 * 1024.0)
        );
        assert!(bytes_per_stock < 64 * 1024);
    }
}
