use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::ErrorKind;
use std::path::Path;
#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::SystemTime;

use domain::{KstDate, StockCode};
use duckdb::{Connection, Row, params};

use crate::calendar::TradingDayCalendar;
use crate::collected_store::{self, CollectedStore, DayIndexState};
use crate::shared_data::CollectorPaths;
use crate::shared_data::micro_minutes::{
    self, BrokerMinuteBucket, COL_BUY_VOLUME, COL_FOREIGN_EST_NET_QTY, COL_LARGE_NET_WON, COL_MID_NET_WON, COL_MINUTE,
    COL_PROGRAM_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_QTY, COL_PROGRAM_SELL_MILLION_WON,
    COL_RETAIL_NET_WON, COL_SELL_VOLUME, COL_SYMBOL, COL_TOP5_FOREIGN_NET_QTY, COL_TOTAL_TRADED_WON, COL_TRADES, COL_WHALE_NET_WON,
    DEFAULT_BUCKETS, DayBounds, FORMAT_VERSION, METADATA_BUCKETS, METADATA_FORMAT_VERSION, MINUTES_PER_DAY, ProgramMinuteBucket,
    TickMinuteBucket,
};

use super::WON_PER_MILLION;
use super::handlers::format_yyyymmdd;

const LATEST_SCAN_CHUNK_DAYS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SummaryColumns {
    Ticks,
    ProgramWithTicks,
    Brokers,
}

#[derive(Debug, Default)]
pub(super) struct DaySummaryBuckets {
    pub has_symbol_rows: bool,
    pub ticks: Vec<TickMinuteBucket>,
    pub program: Vec<ProgramMinuteBucket>,
    pub brokers: Vec<BrokerMinuteBucket>,
}

#[derive(Debug)]
pub(super) enum DaySummary {
    Ready(DaySummaryBuckets),
    NoSummary,
}

#[derive(Debug)]
pub(super) enum SummaryLoadError {
    RawLimitExceeded,
    Io(String),
}

pub(super) struct ClosedSummaryLoad {
    pub days: BTreeMap<KstDate, DaySummary>,
    pub raw_days: usize,
    #[cfg(test)]
    pub ran_duckdb_query: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(super) struct WatchSummaryEntry {
    pub program: Option<(KstDate, f64)>,
    pub whale: Option<(KstDate, f64)>,
}

impl WatchSummaryEntry {
    fn is_empty(&self) -> bool {
        self.program.is_none() && self.whale.is_none()
    }

    fn is_complete(&self) -> bool {
        self.program.is_some() && self.whale.is_some()
    }

    fn merge(&mut self, other: WatchSummaryEntry) {
        if let Some((date, value)) = other.program
            && self.program.is_none_or(|(prev_date, _)| date > prev_date)
        {
            self.program = Some((date, value));
        }
        if let Some((date, value)) = other.whale
            && self.whale.is_none_or(|(prev_date, _)| date > prev_date)
        {
            self.whale = Some((date, value));
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct WatchSummaryStamp {
    pub dates_count: usize,
    pub newest_date: Option<KstDate>,
    pub root_modified: Option<SystemTime>,
    pub newest_dir_modified: Option<SystemTime>,
}

struct CandidateDay {
    date: KstDate,
    date_str: String,
    probe_path: String,
}

struct ScannedClosedDays {
    missing_trading_dates: Vec<KstDate>,
    non_trading_missing_dates: Vec<KstDate>,
    empty_summary_dates: Vec<KstDate>,
    candidates: Vec<CandidateDay>,
}

struct ResolvedDayFiles {
    valid_files: Vec<(KstDate, String)>,
    empty_dates: Vec<KstDate>,
    invalid_dates: Vec<KstDate>,
}

pub(super) struct ClosedSummaryRequest<'a> {
    pub store: &'a Arc<CollectedStore>,
    pub paths: &'a CollectorPaths,
    pub stock: StockCode,
    pub closed_dates: &'a [KstDate],
    pub non_closed_days: usize,
    pub columns: SummaryColumns,
    pub max_raw_days: i64,
}

pub(super) async fn load_closed_summaries(req: ClosedSummaryRequest<'_>) -> Result<ClosedSummaryLoad, SummaryLoadError> {
    load_closed_summaries_inner(req, None, #[cfg(test)] None).await
}

#[cfg(test)]
pub(super) async fn load_closed_summaries_with_hook(
    req: ClosedSummaryRequest<'_>,
    on_blocking_enter: Box<dyn FnOnce() + Send>,
) -> Result<ClosedSummaryLoad, SummaryLoadError> {
    load_closed_summaries_inner(req, Some(on_blocking_enter), None).await
}

#[cfg(test)]
pub(super) async fn load_closed_summaries_counting_fallback(
    req: ClosedSummaryRequest<'_>,
    fallback_probes: Arc<AtomicUsize>,
) -> Result<ClosedSummaryLoad, SummaryLoadError> {
    load_closed_summaries_inner(req, None, Some(fallback_probes)).await
}

async fn load_closed_summaries_inner(
    req: ClosedSummaryRequest<'_>,
    on_blocking_enter: Option<Box<dyn FnOnce() + Send>>,
    #[cfg(test)] fallback_probes: Option<Arc<AtomicUsize>>,
) -> Result<ClosedSummaryLoad, SummaryLoadError> {
    let ClosedSummaryRequest { store, paths, stock, closed_dates, non_closed_days, columns, max_raw_days } = req;
    if non_closed_days as i64 > max_raw_days {
        return Err(SummaryLoadError::RawLimitExceeded);
    }
    if closed_dates.is_empty() {
        return Ok(ClosedSummaryLoad {
            days: BTreeMap::new(),
            raw_days: non_closed_days,
            #[cfg(test)]
            ran_duckdb_query: false,
        });
    }
    let Some(shared_dir) = paths.shared_dir() else {
        let total_raw = non_closed_days + closed_dates.len();
        if total_raw as i64 > max_raw_days {
            return Err(SummaryLoadError::RawLimitExceeded);
        }
        return Ok(ClosedSummaryLoad {
            days: closed_dates.iter().map(|&date| (date, DaySummary::NoSummary)).collect(),
            raw_days: total_raw,
            #[cfg(test)]
            ran_duckdb_query: false,
        });
    };

    let paths_scan = paths.clone();
    let shared_dir_owned = shared_dir.to_path_buf();
    let closed_dates_owned = closed_dates.to_vec();
    let store_scan = Arc::clone(store);
    let scanned = tokio::task::spawn_blocking(move || {
        scan_closed_day_files(&store_scan, &paths_scan, &shared_dir_owned, stock, &closed_dates_owned)
    })
    .await
    .map_err(|e| SummaryLoadError::Io(format!("분 요약 폴더 확인 작업이 실패했습니다: {e}")))?
    .map_err(SummaryLoadError::Io)?;

    if (non_closed_days + scanned.missing_trading_dates.len()) as i64 > max_raw_days {
        return Err(SummaryLoadError::RawLimitExceeded);
    }

    if scanned.candidates.is_empty() {
        let has_valid_summary = !scanned.empty_summary_dates.is_empty();
        let effective_raw_days = if has_valid_summary {
            non_closed_days + scanned.missing_trading_dates.len()
        } else {
            non_closed_days + closed_dates.len()
        };
        if effective_raw_days as i64 > max_raw_days {
            return Err(SummaryLoadError::RawLimitExceeded);
        }
        let mut out = BTreeMap::new();
        for date in scanned.missing_trading_dates {
            out.insert(date, DaySummary::NoSummary);
        }
        for date in scanned.non_trading_missing_dates {
            if has_valid_summary {
                out.insert(date, DaySummary::Ready(DaySummaryBuckets::default()));
            } else {
                out.insert(date, DaySummary::NoSummary);
            }
        }
        for date in scanned.empty_summary_dates {
            out.insert(date, DaySummary::Ready(DaySummaryBuckets::default()));
        }
        return Ok(ClosedSummaryLoad {
            days: out,
            raw_days: effective_raw_days,
            #[cfg(test)]
            ran_duckdb_query: false,
        });
    }

    let permit = store.acquire_permit().await.map_err(SummaryLoadError::Io)?;
    let store_read = Arc::clone(store);
    let shared_dir_read = shared_dir.to_path_buf();
    let closed_count = closed_dates.len();

    let (days, raw_days) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        if let Some(hook) = on_blocking_enter {
            hook();
        }
        read_candidate_files(ReadCandidatesParams {
            store: &store_read,
            shared_dir: &shared_dir_read,
            stock,
            scanned,
            closed_count,
            non_closed_days,
            columns,
            max_raw_days,
            #[cfg(test)]
            fallback_probes,
        })
    })
    .await
    .map_err(|e| SummaryLoadError::Io(format!("분 요약 읽기 작업이 실패했습니다: {e}")))??;

    Ok(ClosedSummaryLoad {
        days,
        raw_days,
        #[cfg(test)]
        ran_duckdb_query: true,
    })
}

pub(super) async fn latest_summary_day(
    store: &Arc<CollectedStore>,
    paths: &CollectorPaths,
    stock: StockCode,
    before_date: KstDate,
    columns: SummaryColumns,
) -> Result<Option<KstDate>, String> {
    let Some(shared_dir) = paths.shared_dir() else {
        return Ok(None);
    };
    let shared_dir_list = shared_dir.to_path_buf();
    let desc_dates = tokio::task::spawn_blocking(move || list_summary_dates_desc(&shared_dir_list, before_date))
        .await
        .map_err(|e| format!("분 요약 날짜 목록 확인 작업이 실패했습니다: {e}"))??;
    if desc_dates.is_empty() {
        return Ok(None);
    }

    let permit = store.acquire_permit().await?;
    let store_read = Arc::clone(store);
    let paths_read = paths.clone();
    let shared_dir_read = shared_dir.to_path_buf();

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let conn = store_read.connect_probed()?;
        for chunk in desc_dates.chunks(LATEST_SCAN_CHUNK_DAYS) {
            let scanned = scan_closed_day_files(&store_read, &paths_read, &shared_dir_read, stock, chunk)?;
            if scanned.candidates.is_empty() {
                continue;
            }
            let resolved = resolve_valid_day_files(&conn, &shared_dir_read, stock, &scanned.candidates)?;
            if resolved.valid_files.is_empty() {
                continue;
            }
            if let Some(found) = find_latest_matching_date(&conn, &resolved.valid_files, stock.as_str(), columns) {
                return Ok(Some(found));
            }
        }
        Ok(None)
    })
    .await
    .map_err(|e| format!("분 요약 최신 날짜 조회 작업이 실패했습니다: {e}"))?
}

pub(super) async fn read_watch_summary_stamp(
    paths: &CollectorPaths,
    before_date: KstDate,
) -> Result<Option<(WatchSummaryStamp, Vec<KstDate>)>, String> {
    let Some(shared_dir) = paths.shared_dir() else {
        return Ok(None);
    };
    let shared_dir_owned = shared_dir.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let desc_dates = list_summary_dates_desc(&shared_dir_owned, before_date)?;
        if desc_dates.is_empty() {
            return Ok(None);
        }
        let root_modified = std::fs::metadata(micro_minutes::root_dir(&shared_dir_owned))
            .ok()
            .and_then(|meta| meta.modified().ok());
        let newest_date = desc_dates.first().copied();
        let newest_dir_modified = newest_date
            .and_then(|date| std::fs::metadata(micro_minutes::day_dir(&shared_dir_owned, &format_yyyymmdd(date))).ok())
            .and_then(|meta| meta.modified().ok());
        Ok(Some((
            WatchSummaryStamp { dates_count: desc_dates.len(), newest_date, root_modified, newest_dir_modified },
            desc_dates,
        )))
    })
    .await
    .map_err(|e| format!("분 요약 디렉터리 확인 작업이 실패했습니다: {e}"))?
}

pub(super) async fn load_watch_summaries_batch(
    store: &Arc<CollectedStore>,
    paths: &CollectorPaths,
    stocks: &[StockCode],
    desc_dates: Vec<KstDate>,
) -> Result<HashMap<StockCode, Option<WatchSummaryEntry>>, String> {
    let mut empty: HashMap<StockCode, Option<WatchSummaryEntry>> = stocks.iter().copied().map(|stock| (stock, None)).collect();
    let Some(shared_dir) = paths.shared_dir() else {
        return Ok(empty);
    };
    if stocks.is_empty() || desc_dates.is_empty() {
        return Ok(empty);
    }

    let permit = store.acquire_permit().await?;
    let store_read = Arc::clone(store);
    let shared_dir_read = shared_dir.to_path_buf();
    let stocks_owned = stocks.to_vec();

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let conn = store_read.connect_probed()?;
        let mut remaining: HashSet<StockCode> = stocks_owned.iter().copied().collect();
        let mut offset = 0usize;
        let mut chunk_index = 0usize;
        while offset < desc_dates.len() && !remaining.is_empty() {
            let chunk_len = match chunk_index {
                0 => 1,
                1 => 7,
                2 => 16,
                _ => LATEST_SCAN_CHUNK_DAYS,
            };
            let end = (offset + chunk_len).min(desc_dates.len());
            let chunk = &desc_dates[offset..end];
            offset = end;
            chunk_index += 1;

            let valid_days = resolve_chunk_day_buckets(&conn, &shared_dir_read, chunk)?;
            if valid_days.is_empty() {
                continue;
            }
            let chunk_files = collect_chunk_bucket_files(&shared_dir_read, &valid_days, &remaining)?;
            if chunk_files.is_empty() {
                continue;
            }
            let chunk_hits = query_watch_chunk_resilient(&conn, &chunk_files, &remaining);
            for (stock, entry) in chunk_hits {
                let merged = empty.entry(stock).or_insert(None).get_or_insert_with(WatchSummaryEntry::default);
                merged.merge(entry);
                if merged.is_complete() {
                    remaining.remove(&stock);
                }
            }
        }
        Ok(empty)
    })
    .await
    .map_err(|e| format!("관심종목 분 요약 일괄 조회 작업이 실패했습니다: {e}"))?
}

fn query_batch_or_each<Item, BatchOut, RunBatch, MergeOne>(
    items: &[Item],
    batch_warn: &'static str,
    item_warn: &'static str,
    item_label: impl Fn(&Item) -> &str,
    mut run_batch: RunBatch,
    mut init: BatchOut,
    mut merge_one: MergeOne,
) -> BatchOut
where
    RunBatch: FnMut(&[Item]) -> Result<BatchOut, String>,
    MergeOne: FnMut(&mut BatchOut, &Item, BatchOut),
{
    if items.is_empty() {
        return init;
    }
    match run_batch(items) {
        Ok(result) => result,
        Err(batch_err) => {
            tracing::warn!(reason = %batch_err, files = items.len(), "{batch_warn}");
            for item in items {
                match run_batch(std::slice::from_ref(item)) {
                    Ok(single) => merge_one(&mut init, item, single),
                    Err(single_err) => {
                        tracing::warn!(path = %item_label(item), reason = %single_err, "{item_warn}");
                    }
                }
            }
            init
        }
    }
}

fn probe_sibling_buckets(
    conn: &Connection,
    day_dir: &Path,
    skip_path: &str,
    expected_version: &str,
) -> Result<Option<(String, usize)>, String> {
    for path in list_parquets_in_dir(day_dir)? {
        if path == skip_path {
            continue;
        }
        if let Ok(meta) = query_kv_metadata_batch(conn, std::slice::from_ref(&path))
            && let Some(buckets) = parse_valid_buckets(meta.get(&path), expected_version)
        {
            return Ok(Some((path, buckets)));
        }
    }
    Ok(None)
}

fn resolve_chunk_day_buckets(conn: &Connection, shared_dir: &Path, dates: &[KstDate]) -> Result<Vec<(KstDate, String, usize)>, String> {
    let mut probes: Vec<(KstDate, String, String)> = Vec::with_capacity(dates.len());
    for &date in dates {
        let date_str = format_yyyymmdd(date);
        let dir = micro_minutes::day_dir(shared_dir, &date_str);
        if let Some(probe_path) = first_parquet_in_dir(&dir)? {
            probes.push((date, date_str, probe_path));
        }
    }
    if probes.is_empty() {
        return Ok(Vec::new());
    }
    let probe_paths: Vec<String> = probes.iter().map(|(_, _, path)| path.clone()).collect();
    let meta = read_kv_metadata_resilient(conn, &probe_paths);
    let expected_version = FORMAT_VERSION.to_string();
    let mut valid = Vec::with_capacity(probes.len());
    for (date, date_str, probe_path) in probes {
        if let Some(buckets) = parse_valid_buckets(meta.get(&probe_path), &expected_version) {
            valid.push((date, date_str, buckets));
        } else {
            let dir = micro_minutes::day_dir(shared_dir, &date_str);
            if let Some((_, buckets)) = probe_sibling_buckets(conn, &dir, &probe_path, &expected_version)? {
                valid.push((date, date_str, buckets));
            }
        }
    }
    Ok(valid)
}

fn collect_chunk_bucket_files(
    shared_dir: &Path,
    valid_days: &[(KstDate, String, usize)],
    remaining: &HashSet<StockCode>,
) -> Result<Vec<(KstDate, String)>, String> {
    let mut files = Vec::new();
    for (date, date_str, buckets) in valid_days {
        let mut bucket_ids = BTreeSet::new();
        for stock in remaining {
            bucket_ids.insert(micro_minutes::bucket_of(stock.as_str(), *buckets));
        }
        for bucket in bucket_ids {
            let path = micro_minutes::bucket_path(shared_dir, date_str, bucket);
            if collected_store::file_exists(&path)? {
                files.push((*date, collected_store::path_str(&path)?.to_owned()));
            }
        }
    }
    Ok(files)
}

fn query_watch_chunk_resilient(
    conn: &Connection,
    chunk_files: &[(KstDate, String)],
    remaining: &HashSet<StockCode>,
) -> HashMap<StockCode, WatchSummaryEntry> {
    query_batch_or_each(
        chunk_files,
        "관심종목 분 요약 일괄 조회 실패로 파일별 조회로 전환합니다",
        "손상된 관심종목 분 요약 파일을 건너뜁니다",
        |(_, path)| path.as_str(),
        |files| query_watch_files_batch(conn, files, remaining),
        HashMap::new(),
        |merged, _, single_hits| {
            for (stock, entry) in single_hits {
                merged.entry(stock).or_default().merge(entry);
            }
        },
    )
}

fn query_watch_files_batch(
    conn: &Connection,
    files: &[(KstDate, String)],
    remaining: &HashSet<StockCode>,
) -> Result<HashMap<StockCode, WatchSummaryEntry>, String> {
    let path_to_date: HashMap<&str, KstDate> = files.iter().map(|(date, path)| (path.as_str(), *date)).collect();
    let paths: Vec<String> = files.iter().map(|(_, path)| path.clone()).collect();
    let path_list = sql_path_list(&paths);
    let mut stock_codes: Vec<&str> = remaining.iter().map(StockCode::as_str).collect();
    stock_codes.sort_unstable();
    let symbol_list = stock_codes.iter().map(|code| sql_string_literal(code)).collect::<Vec<_>>().join(", ");

    let sql = format!(
        "SELECT filename, {COL_SYMBOL}, \
                CAST(SUM(CASE WHEN {COL_TRADES} > 0 THEN {COL_WHALE_NET_WON} ELSE 0 END) AS DOUBLE) AS whale_sum, \
                COUNT(*) FILTER (WHERE {COL_TRADES} > 0) AS tick_rows, \
                arg_max({COL_PROGRAM_NET_BUY_MILLION_WON}, {COL_MINUTE}) FILTER (WHERE {COL_PROGRAM_NET_BUY_MILLION_WON} IS NOT NULL) AS last_prog_net \
         FROM read_parquet([{path_list}], filename = true) \
         WHERE {COL_SYMBOL} IN ({symbol_list}) \
         GROUP BY filename, {COL_SYMBOL}"
    );

    let mut stmt = conn.prepare(&sql).map_err(|e| format!("관심종목 분 요약 질의 준비 실패: {e}"))?;
    let mut rows = stmt.query([]).map_err(|e| format!("관심종목 분 요약 읽기 실패: {e}"))?;
    let mut best: HashMap<StockCode, WatchSummaryEntry> = HashMap::new();
    while let Some(row) = rows.next().map_err(|e| format!("관심종목 분 요약 행 읽기 실패: {e}"))? {
        let filename: String = row.get(0).map_err(|e| format!("관심종목 파일명 읽기 실패: {e}"))?;
        let symbol_raw: String = row.get(1).map_err(|e| format!("관심종목 코드 읽기 실패: {e}"))?;
        let whale_sum: f64 = row.get(2).map_err(|e| format!("관심종목 고래 합계 읽기 실패: {e}"))?;
        let tick_rows: i64 = row.get(3).map_err(|e| format!("관심종목 체결 행 수 읽기 실패: {e}"))?;
        let last_prog_net: Option<i64> = row.get(4).map_err(|e| format!("관심종목 프로그램 순매수 읽기 실패: {e}"))?;

        let Some(&date) = path_to_date.get(filename.as_str()) else { continue };
        let Ok(stock) = StockCode::parse(&symbol_raw) else { continue };
        let entry = WatchSummaryEntry {
            program: last_prog_net.map(|v| (date, v as f64)),
            whale: (tick_rows > 0).then_some((date, whale_sum / WON_PER_MILLION)),
        };
        if entry.is_empty() {
            continue;
        }
        best.entry(stock).or_default().merge(entry);
    }
    Ok(best)
}

fn dir_exists(path: &Path) -> Result<bool, String> {
    match std::fs::metadata(path) {
        Ok(meta) => Ok(meta.is_dir()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{}를 확인할 수 없습니다: {e}", path.display())),
    }
}

fn list_parquets_in_dir(dir: &Path) -> Result<Vec<String>, String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("{}를 읽을 수 없습니다: {e}", dir.display())),
    };
    let mut paths = Vec::new();
    for entry in entries {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("parquet") {
            continue;
        }
        if !entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
            continue;
        }
        if let Some(path_text) = path.to_str() {
            paths.push(path_text.to_owned());
        }
    }
    paths.sort_unstable();
    Ok(paths)
}

fn first_parquet_in_dir(dir: &Path) -> Result<Option<String>, String> {
    Ok(list_parquets_in_dir(dir)?.into_iter().next())
}

fn list_summary_dates_desc(shared_dir: &Path, before_date: KstDate) -> Result<Vec<KstDate>, String> {
    let root = micro_minutes::root_dir(shared_dir);
    let entries = match std::fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("{}를 읽을 수 없습니다: {e}", root.display())),
    };
    let mut dates = Vec::new();
    for entry in entries {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else { continue };
        if let Some(date) = KstDate::parse_yyyymmdd(name_str)
            && date < before_date
        {
            dates.push(date);
        }
    }
    dates.sort_unstable_by(|a, b| b.cmp(a));
    Ok(dates)
}

fn hint_buckets_for_day(store: &CollectedStore, hoga_dir: Option<&Path>, date_str: &str) -> usize {
    let Some(dir) = hoga_dir else {
        return DEFAULT_BUCKETS;
    };
    match store.load_day_index(dir, date_str) {
        Ok((_, DayIndexState::Ready(index))) if index.buckets > 0 => index.buckets as usize,
        _ => DEFAULT_BUCKETS,
    }
}

fn raw_store_day_exists(hoga_dir: Option<&Path>, date_str: &str) -> Result<bool, String> {
    let Some(dir) = hoga_dir else {
        return Ok(false);
    };
    dir_exists(&collected_store::warm::day_dir(dir, date_str))
}

fn scan_closed_day_files(
    store: &CollectedStore,
    paths: &CollectorPaths,
    shared_dir: &Path,
    stock: StockCode,
    closed_dates: &[KstDate],
) -> Result<ScannedClosedDays, String> {
    let calendar = TradingDayCalendar::load(paths, closed_dates.iter().map(|date| date.year()));
    let hoga_dir = paths.hoga_dir();
    let mut missing_trading_dates = Vec::new();
    let mut non_trading_missing_dates = Vec::new();
    let mut empty_summary_dates = Vec::new();
    let mut candidates = Vec::new();

    for &date in closed_dates {
        let date_str = format_yyyymmdd(date);
        let day_dir = micro_minutes::day_dir(shared_dir, &date_str);
        if !dir_exists(&day_dir)? {
            if calendar.is_trading_day(date) || raw_store_day_exists(hoga_dir, &date_str)? {
                missing_trading_dates.push(date);
            } else {
                non_trading_missing_dates.push(date);
            }
            continue;
        }
        let hint_buckets = hint_buckets_for_day(store, hoga_dir, &date_str);
        let hint_path = micro_minutes::symbol_bucket_path(shared_dir, &date_str, stock.as_str(), hint_buckets);
        if collected_store::file_exists(&hint_path)? {
            candidates.push(CandidateDay {
                date,
                date_str,
                probe_path: collected_store::path_str(&hint_path)?.to_owned(),
            });
            continue;
        }
        match first_parquet_in_dir(&day_dir)? {
            Some(probe_path) => candidates.push(CandidateDay { date, date_str, probe_path }),
            None => empty_summary_dates.push(date),
        }
    }

    Ok(ScannedClosedDays { missing_trading_dates, non_trading_missing_dates, empty_summary_dates, candidates })
}

fn sql_string_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn sql_path_list(paths: &[String]) -> String {
    paths.iter().map(|path| sql_string_literal(path)).collect::<Vec<_>>().join(", ")
}

type FileKvMeta = HashMap<String, (Option<String>, Option<String>)>;

fn query_kv_metadata_batch(conn: &Connection, paths: &[String]) -> Result<FileKvMeta, String> {
    let path_list = sql_path_list(paths);
    let version_key = sql_string_literal(METADATA_FORMAT_VERSION);
    let buckets_key = sql_string_literal(METADATA_BUCKETS);
    let sql = format!(
        "SELECT file_name, CAST(key AS VARCHAR) AS k, CAST(value AS VARCHAR) AS v \
         FROM parquet_kv_metadata([{path_list}]) \
         WHERE CAST(key AS VARCHAR) IN ({version_key}, {buckets_key})"
    );
    let mut meta_by_file: FileKvMeta = HashMap::new();
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("분 요약 메타데이터 질의 준비 실패: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            let file_name: String = row.get(0)?;
            let key: String = row.get(1)?;
            let value: String = row.get(2)?;
            Ok((file_name, key, value))
        })
        .map_err(|e| format!("분 요약 메타데이터 읽기 실패: {e}"))?;
    for row in rows {
        let (file_name, key, value) = row.map_err(|e| format!("분 요약 메타데이터 행 읽기 실패: {e}"))?;
        let entry = meta_by_file.entry(file_name).or_default();
        if key == METADATA_FORMAT_VERSION {
            entry.0 = Some(value);
        } else if key == METADATA_BUCKETS {
            entry.1 = Some(value);
        }
    }
    Ok(meta_by_file)
}

fn read_kv_metadata_resilient(conn: &Connection, paths: &[String]) -> FileKvMeta {
    query_batch_or_each(
        paths,
        "분 요약 일괄 메타데이터 읽기 실패로 파일별 검증으로 전환합니다",
        "손상되거나 읽을 수 없는 분 요약 파일을 원본 폴백으로 넘깁니다",
        String::as_str,
        |slice| query_kv_metadata_batch(conn, slice),
        HashMap::new(),
        |merged, _, single| merged.extend(single),
    )
}

fn parse_valid_buckets(meta: Option<&(Option<String>, Option<String>)>, expected_version: &str) -> Option<usize> {
    let (version, buckets) = meta?;
    if version.as_deref() != Some(expected_version) {
        return None;
    }
    buckets.as_deref()?.parse::<usize>().ok().filter(|&count| count > 0)
}

fn resolve_valid_day_files(
    conn: &Connection,
    shared_dir: &Path,
    stock: StockCode,
    candidates: &[CandidateDay],
) -> Result<ResolvedDayFiles, String> {
    let probe_paths: Vec<String> = candidates.iter().map(|c| c.probe_path.clone()).collect();
    let probe_meta = read_kv_metadata_resilient(conn, &probe_paths);
    let expected_version = FORMAT_VERSION.to_string();

    let mut valid_files = Vec::with_capacity(candidates.len());
    let mut empty_dates = Vec::new();
    let mut invalid_dates = Vec::new();
    let mut recheck_files: Vec<(KstDate, String, usize)> = Vec::new();

    for candidate in candidates {
        let (actual_buckets, validated_path, probe_failed) =
            if let Some(buckets) = parse_valid_buckets(probe_meta.get(&candidate.probe_path), &expected_version) {
                (buckets, candidate.probe_path.clone(), false)
            } else {
                let day_dir = micro_minutes::day_dir(shared_dir, &candidate.date_str);
                let Some((sibling_path, buckets)) =
                    probe_sibling_buckets(conn, &day_dir, &candidate.probe_path, &expected_version)?
                else {
                    invalid_dates.push(candidate.date);
                    continue;
                };
                (buckets, sibling_path, true)
            };
        let actual_path = micro_minutes::symbol_bucket_path(shared_dir, &candidate.date_str, stock.as_str(), actual_buckets);
        let actual_path_str = collected_store::path_str(&actual_path)?.to_owned();
        if probe_failed && actual_path_str == candidate.probe_path {
            invalid_dates.push(candidate.date);
        } else if actual_path_str == validated_path {
            valid_files.push((candidate.date, actual_path_str));
        } else if !collected_store::file_exists(&actual_path)? {
            empty_dates.push(candidate.date);
        } else {
            recheck_files.push((candidate.date, actual_path_str, actual_buckets));
        }
    }

    if !recheck_files.is_empty() {
        let recheck_paths: Vec<String> = recheck_files.iter().map(|(_, path, _)| path.clone()).collect();
        let recheck_meta = read_kv_metadata_resilient(conn, &recheck_paths);
        for (date, path, expected_buckets) in recheck_files {
            if parse_valid_buckets(recheck_meta.get(&path), &expected_version) == Some(expected_buckets) {
                valid_files.push((date, path));
            } else {
                invalid_dates.push(date);
            }
        }
    }

    Ok(ResolvedDayFiles { valid_files, empty_dates, invalid_dates })
}

struct ReadCandidatesParams<'a> {
    store: &'a CollectedStore,
    shared_dir: &'a Path,
    stock: StockCode,
    scanned: ScannedClosedDays,
    closed_count: usize,
    non_closed_days: usize,
    columns: SummaryColumns,
    max_raw_days: i64,
    #[cfg(test)]
    fallback_probes: Option<Arc<AtomicUsize>>,
}

fn read_candidate_files(params: ReadCandidatesParams<'_>) -> Result<(BTreeMap<KstDate, DaySummary>, usize), SummaryLoadError> {
    let ReadCandidatesParams {
        store,
        shared_dir,
        stock,
        scanned,
        closed_count,
        non_closed_days,
        columns,
        max_raw_days,
        #[cfg(test)]
        fallback_probes,
    } = params;
    let conn = store.connect_probed().map_err(SummaryLoadError::Io)?;
    let resolved = resolve_valid_day_files(&conn, shared_dir, stock, &scanned.candidates).map_err(SummaryLoadError::Io)?;

    let base_raw_days = non_closed_days + scanned.missing_trading_dates.len() + resolved.invalid_dates.len();
    if base_raw_days as i64 > max_raw_days {
        return Err(SummaryLoadError::RawLimitExceeded);
    }

    let mut degraded_days = 0usize;
    let mut by_date: BTreeMap<KstDate, DaySummaryBuckets> = BTreeMap::new();
    let mut path_to_day: HashMap<String, (KstDate, i64)> = HashMap::with_capacity(resolved.valid_files.len());
    let mut valid_paths = Vec::with_capacity(resolved.valid_files.len());
    for (date, path) in &resolved.valid_files {
        let day_start_sec = DayBounds::from_date(*date).day_start_sec();
        by_date.insert(*date, DaySummaryBuckets::default());
        path_to_day.insert(path.clone(), (*date, day_start_sec));
        valid_paths.push(path.clone());
    }

    let mut degraded_dates = Vec::new();
    if !valid_paths.is_empty()
        && let Err(batch_err) = query_summary_files(&conn, &valid_paths, stock.as_str(), columns, &path_to_day, &mut by_date)
    {
        tracing::warn!(reason = %batch_err, files = valid_paths.len(), "분 요약 일괄 읽기 실패로 파일별 읽기로 전환합니다");
        by_date.clear();
        for (date, path) in &resolved.valid_files {
            #[cfg(test)]
            if let Some(counter) = &fallback_probes {
                counter.fetch_add(1, Ordering::Relaxed);
            }
            by_date.insert(*date, DaySummaryBuckets::default());
            if let Err(file_err) = query_summary_files(&conn, std::slice::from_ref(path), stock.as_str(), columns, &path_to_day, &mut by_date) {
                tracing::warn!(path = %path, reason = %file_err, "손상된 분 요약 파일을 원본 폴백으로 넘깁니다");
                by_date.remove(date);
                degraded_dates.push(*date);
                degraded_days += 1;
                if (base_raw_days + degraded_days) as i64 > max_raw_days {
                    return Err(SummaryLoadError::RawLimitExceeded);
                }
            }
        }
    }

    let valid_summary_days = scanned.empty_summary_dates.len() + resolved.empty_dates.len() + by_date.len();
    let effective_raw_days = if valid_summary_days > 0 {
        base_raw_days + degraded_days
    } else {
        non_closed_days + closed_count
    };
    if effective_raw_days as i64 > max_raw_days {
        return Err(SummaryLoadError::RawLimitExceeded);
    }

    let mut out = BTreeMap::new();
    for date in scanned.missing_trading_dates {
        out.insert(date, DaySummary::NoSummary);
    }
    for date in scanned.non_trading_missing_dates {
        if valid_summary_days > 0 {
            out.insert(date, DaySummary::Ready(DaySummaryBuckets::default()));
        } else {
            out.insert(date, DaySummary::NoSummary);
        }
    }
    for date in scanned.empty_summary_dates {
        out.insert(date, DaySummary::Ready(DaySummaryBuckets::default()));
    }
    for date in resolved.empty_dates {
        out.insert(date, DaySummary::Ready(DaySummaryBuckets::default()));
    }
    for date in resolved.invalid_dates {
        out.insert(date, DaySummary::NoSummary);
    }
    for date in degraded_dates {
        out.insert(date, DaySummary::NoSummary);
    }
    for (date, mut buckets) in by_date {
        buckets.ticks.sort_unstable_by_key(|bucket| bucket.minute_unix);
        buckets.program.sort_unstable_by_key(|bucket| bucket.minute_unix);
        buckets.brokers.sort_unstable_by_key(|bucket| bucket.minute_unix);
        out.insert(date, DaySummary::Ready(buckets));
    }
    Ok((out, effective_raw_days))
}

fn find_latest_matching_date(
    conn: &Connection,
    valid_files: &[(KstDate, String)],
    stock_code: &str,
    columns: SummaryColumns,
) -> Option<KstDate> {
    let path_to_date: HashMap<&str, KstDate> = valid_files.iter().map(|(date, path)| (path.as_str(), *date)).collect();
    let paths: Vec<String> = valid_files.iter().map(|(_, path)| path.clone()).collect();
    match query_matching_filenames(conn, &paths, stock_code, columns) {
        Ok(found) => found.iter().filter_map(|path| path_to_date.get(path.as_str()).copied()).max(),
        Err(batch_err) => {
            tracing::warn!(reason = %batch_err, files = paths.len(), "분 요약 최신일 일괄 조회 실패로 파일별 조회로 전환합니다");
            let mut latest: Option<KstDate> = None;
            for (date, path) in valid_files {
                if latest.is_some_and(|best| best >= *date) {
                    continue;
                }
                match query_matching_filenames(conn, std::slice::from_ref(path), stock_code, columns) {
                    Ok(found) if !found.is_empty() => latest = Some(*date),
                    Ok(_) => {}
                    Err(single_err) => {
                        tracing::warn!(path = %path, reason = %single_err, "손상된 분 요약 파일을 건너뜁니다");
                    }
                }
            }
            latest
        }
    }
}

fn latest_check_clause(columns: SummaryColumns) -> (&'static [&'static str], String) {
    match columns {
        SummaryColumns::Ticks => (
            &[
                COL_MINUTE,
                COL_TRADES,
                COL_BUY_VOLUME,
                COL_SELL_VOLUME,
                COL_TOTAL_TRADED_WON,
                COL_WHALE_NET_WON,
                COL_LARGE_NET_WON,
                COL_MID_NET_WON,
                COL_RETAIL_NET_WON,
            ],
            format!("{COL_TRADES} > 0"),
        ),
        SummaryColumns::ProgramWithTicks => (
            &[
                COL_MINUTE,
                COL_TRADES,
                COL_BUY_VOLUME,
                COL_SELL_VOLUME,
                COL_TOTAL_TRADED_WON,
                COL_WHALE_NET_WON,
                COL_LARGE_NET_WON,
                COL_MID_NET_WON,
                COL_RETAIL_NET_WON,
                COL_PROGRAM_NET_BUY_QTY,
                COL_PROGRAM_NET_BUY_MILLION_WON,
                COL_PROGRAM_BUY_MILLION_WON,
                COL_PROGRAM_SELL_MILLION_WON,
            ],
            format!(
                "{COL_PROGRAM_NET_BUY_QTY} IS NOT NULL AND {COL_PROGRAM_NET_BUY_MILLION_WON} IS NOT NULL \
                 AND {COL_PROGRAM_BUY_MILLION_WON} IS NOT NULL AND {COL_PROGRAM_SELL_MILLION_WON} IS NOT NULL"
            ),
        ),
        SummaryColumns::Brokers => (
            &[COL_MINUTE, COL_FOREIGN_EST_NET_QTY, COL_TOP5_FOREIGN_NET_QTY],
            format!("{COL_TOP5_FOREIGN_NET_QTY} IS NOT NULL"),
        ),
    }
}

fn query_matching_filenames(
    conn: &Connection,
    paths: &[String],
    stock_code: &str,
    columns: SummaryColumns,
) -> Result<Vec<String>, String> {
    let path_list = sql_path_list(paths);
    let (check_cols, predicate) = latest_check_clause(columns);
    let agg_cols = check_cols
        .iter()
        .map(|col| format!("MAX({col})"))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT filename, {agg_cols} \
         FROM read_parquet([{path_list}], filename = true) \
         WHERE {COL_SYMBOL} = ? AND {predicate} \
         GROUP BY filename"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("분 요약 존재 확인 질의 준비 실패: {e}"))?;
    let mut rows = stmt.query(params![stock_code]).map_err(|e| format!("분 요약 존재 확인 읽기 실패: {e}"))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| format!("분 요약 존재 확인 행 읽기 실패: {e}"))? {
        let filename: String = row.get(0).map_err(|e| format!("분 요약 파일명 읽기 실패: {e}"))?;
        for idx in 1..=check_cols.len() {
            let _: Option<i64> = row.get(idx).map_err(|e| format!("분 요약 열 읽기 실패: {e}"))?;
        }
        out.push(filename);
    }
    Ok(out)
}

fn minute_unix_checked(day_start_sec: i64, minute: i64) -> Option<i64> {
    if !(0..MINUTES_PER_DAY as i64).contains(&minute) {
        return None;
    }
    Some(day_start_sec + minute * 60)
}

fn select_columns_sql(columns: SummaryColumns) -> String {
    match columns {
        SummaryColumns::Ticks => format!(
            "filename, {COL_MINUTE}, {COL_TRADES}, {COL_BUY_VOLUME}, {COL_SELL_VOLUME}, \
             {COL_TOTAL_TRADED_WON}, {COL_WHALE_NET_WON}, {COL_LARGE_NET_WON}, {COL_MID_NET_WON}, {COL_RETAIL_NET_WON}"
        ),
        SummaryColumns::ProgramWithTicks => format!(
            "filename, {COL_MINUTE}, {COL_TRADES}, {COL_BUY_VOLUME}, {COL_SELL_VOLUME}, \
             {COL_TOTAL_TRADED_WON}, {COL_WHALE_NET_WON}, {COL_LARGE_NET_WON}, {COL_MID_NET_WON}, {COL_RETAIL_NET_WON}, \
             {COL_PROGRAM_NET_BUY_QTY}, {COL_PROGRAM_NET_BUY_MILLION_WON}, {COL_PROGRAM_BUY_MILLION_WON}, {COL_PROGRAM_SELL_MILLION_WON}"
        ),
        SummaryColumns::Brokers => format!("filename, {COL_MINUTE}, {COL_FOREIGN_EST_NET_QTY}, {COL_TOP5_FOREIGN_NET_QTY}"),
    }
}

fn decode_tick_bucket(minute_unix: i64, row: &Row<'_>) -> duckdb::Result<Option<TickMinuteBucket>> {
    let trades: i64 = row.get(2)?;
    if trades <= 0 {
        return Ok(None);
    }
    let buy_volume: i64 = row.get(3)?;
    let sell_volume: i64 = row.get(4)?;
    let total_traded_won: i64 = row.get(5)?;
    let whale_net_won: i64 = row.get(6)?;
    let large_net_won: i64 = row.get(7)?;
    let mid_net_won: i64 = row.get(8)?;
    let retail_net_won: i64 = row.get(9)?;
    Ok(Some(TickMinuteBucket {
        minute_unix,
        whale_won: i128::from(whale_net_won),
        large_won: i128::from(large_net_won),
        mid_won: i128::from(mid_net_won),
        retail_won: i128::from(retail_net_won),
        total_traded_won: total_traded_won.max(0) as u128,
        tick_count: trades as u64,
        buy_vol: buy_volume.max(0) as u64,
        sell_vol: sell_volume.max(0) as u64,
    }))
}

fn query_summary_files(
    conn: &Connection,
    paths: &[String],
    stock_code: &str,
    columns: SummaryColumns,
    path_to_day: &HashMap<String, (KstDate, i64)>,
    by_date: &mut BTreeMap<KstDate, DaySummaryBuckets>,
) -> Result<(), String> {
    let path_list = sql_path_list(paths);
    let select_cols = select_columns_sql(columns);
    let sql = format!("SELECT {select_cols} FROM read_parquet([{path_list}], filename = true) WHERE {COL_SYMBOL} = ?");
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("분 요약 질의 준비 실패: {e}"))?;
    let mut rows = stmt.query(params![stock_code]).map_err(|e| format!("분 요약 읽기 실패: {e}"))?;

    while let Some(row) = rows.next().map_err(|e| format!("분 요약 행 읽기 실패: {e}"))? {
        let filename: String = row.get(0).map_err(|e| format!("분 요약 파일명 읽기 실패: {e}"))?;
        let minute: i64 = row.get(1).map_err(|e| format!("분 요약 분 읽기 실패: {e}"))?;
        let Some(&(date, day_start_sec)) = path_to_day.get(&filename) else { continue };
        let Some(minute_unix) = minute_unix_checked(day_start_sec, minute) else { continue };
        let Some(entry) = by_date.get_mut(&date) else { continue };
        entry.has_symbol_rows = true;

        match columns {
            SummaryColumns::Ticks => {
                if let Some(tick) = decode_tick_bucket(minute_unix, row).map_err(|e| format!("체결 분 요약 열 읽기 실패: {e}"))? {
                    entry.ticks.push(tick);
                }
            }
            SummaryColumns::ProgramWithTicks => {
                if let Some(tick) = decode_tick_bucket(minute_unix, row).map_err(|e| format!("체결 분 요약 열 읽기 실패: {e}"))? {
                    entry.ticks.push(tick);
                }
                let net_buy_qty: Option<i64> = row.get(10).map_err(|e| format!("프로그램 순매수량 읽기 실패: {e}"))?;
                let net_buy_million_won: Option<i64> = row.get(11).map_err(|e| format!("프로그램 순매수대금 읽기 실패: {e}"))?;
                let buy_million_won: Option<i64> = row.get(12).map_err(|e| format!("프로그램 매수대금 읽기 실패: {e}"))?;
                let sell_million_won: Option<i64> = row.get(13).map_err(|e| format!("프로그램 매도대금 읽기 실패: {e}"))?;
                if let (Some(net_buy_qty), Some(net_buy_million_won), Some(buy_million_won), Some(sell_million_won)) =
                    (net_buy_qty, net_buy_million_won, buy_million_won, sell_million_won)
                {
                    entry.program.push(ProgramMinuteBucket {
                        minute_unix,
                        net_buy_amount_million_won: net_buy_million_won,
                        net_buy_qty,
                        buy_amount_million_won: buy_million_won.max(0) as u64,
                        sell_amount_million_won: sell_million_won.max(0) as u64,
                    });
                }
            }
            SummaryColumns::Brokers => {
                let foreign_est_net_qty: Option<i64> = row.get(2).map_err(|e| format!("외국인 추정 순매수 읽기 실패: {e}"))?;
                let top5_foreign_net_qty: Option<i64> = row.get(3).map_err(|e| format!("상위5 외국계 순매수 읽기 실패: {e}"))?;
                if let Some(top5_foreign_net_qty) = top5_foreign_net_qty {
                    entry.brokers.push(BrokerMinuteBucket {
                        minute_unix,
                        foreign_est_net_qty,
                        top5_foreign_net_qty,
                    });
                }
            }
        }
    }
    Ok(())
}
