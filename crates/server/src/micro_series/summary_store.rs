use std::collections::{BTreeMap, HashMap};
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use domain::{KstDate, StockCode};
use duckdb::{Connection, params};

use crate::collected_store::{self, CollectedStore};
use crate::micro_series::{BrokerMinuteBucket, ProgramMinuteBucket, TickMinuteBucket, format_yyyymmdd};
use crate::shared_data::micro_minutes::{
    self, COL_BUY_VOLUME, COL_FOREIGN_EST_NET_QTY, COL_LARGE_NET_WON, COL_MID_NET_WON, COL_MINUTE, COL_PROGRAM_BUY_MILLION_WON,
    COL_PROGRAM_NET_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_QTY, COL_PROGRAM_SELL_MILLION_WON, COL_RETAIL_NET_WON, COL_SELL_VOLUME, COL_SYMBOL,
    COL_TOP5_FOREIGN_NET_QTY, COL_TOTAL_TRADED_WON, COL_TRADES, COL_WHALE_NET_WON, DEFAULT_BUCKETS, DayBounds, FORMAT_VERSION, METADATA_BUCKETS,
    METADATA_FORMAT_VERSION, MINUTES_PER_DAY,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SummaryColumns {
    Ticks,
    ProgramWithTicks,
    Brokers,
}

#[derive(Debug, Default)]
pub(super) struct DaySummaryBuckets {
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

struct ScannedClosedDays {
    no_dir_dates: Vec<KstDate>,
    empty_summary_dates: Vec<KstDate>,
    candidate_files: Vec<(KstDate, String)>,
}

pub(super) async fn load_closed_summaries(
    store: &Arc<CollectedStore>,
    shared_dir: Option<&Path>,
    stock: StockCode,
    closed_dates: &[KstDate],
    columns: SummaryColumns,
    max_raw_days: i64,
    query_counter: &AtomicU64,
) -> Result<BTreeMap<KstDate, DaySummary>, SummaryLoadError> {
    if closed_dates.is_empty() {
        return Ok(BTreeMap::new());
    }
    let Some(shared_dir) = shared_dir else {
        if closed_dates.len() as i64 > max_raw_days {
            return Err(SummaryLoadError::RawLimitExceeded);
        }
        return Ok(closed_dates.iter().map(|&date| (date, DaySummary::NoSummary)).collect());
    };

    let shared_dir_owned = shared_dir.to_path_buf();
    let closed_dates_owned = closed_dates.to_vec();
    let scanned = tokio::task::spawn_blocking(move || scan_closed_day_files(&shared_dir_owned, stock, &closed_dates_owned))
        .await
        .map_err(|e| SummaryLoadError::Io(format!("분 요약 폴더 확인 작업이 실패했습니다: {e}")))?
        .map_err(SummaryLoadError::Io)?;

    if scanned.no_dir_dates.len() as i64 > max_raw_days {
        return Err(SummaryLoadError::RawLimitExceeded);
    }

    let mut out = BTreeMap::new();
    for date in &scanned.no_dir_dates {
        out.insert(*date, DaySummary::NoSummary);
    }
    for date in &scanned.empty_summary_dates {
        out.insert(*date, DaySummary::Ready(DaySummaryBuckets::default()));
    }

    if scanned.candidate_files.is_empty() {
        return Ok(out);
    }

    query_counter.fetch_add(1, Ordering::Relaxed);
    let _permit = store.acquire_permit().await.map_err(SummaryLoadError::Io)?;
    let store = Arc::clone(store);
    let candidate_files = scanned.candidate_files;
    let no_dir_count = scanned.no_dir_dates.len();

    let queried = tokio::task::spawn_blocking(move || {
        read_candidate_files(&store, stock, candidate_files, columns, no_dir_count, max_raw_days)
    })
    .await
    .map_err(|e| SummaryLoadError::Io(format!("분 요약 읽기 작업이 실패했습니다: {e}")))??;

    out.extend(queried);
    Ok(out)
}

fn dir_exists(path: &Path) -> Result<bool, String> {
    match std::fs::metadata(path) {
        Ok(meta) => Ok(meta.is_dir()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("{}를 확인할 수 없습니다: {e}", path.display())),
    }
}

fn scan_closed_day_files(shared_dir: &Path, stock: StockCode, closed_dates: &[KstDate]) -> Result<ScannedClosedDays, String> {
    let mut no_dir_dates = Vec::new();
    let mut empty_summary_dates = Vec::new();
    let mut candidate_files = Vec::new();

    for &date in closed_dates {
        let date_str = format_yyyymmdd(date);
        let day_dir = micro_minutes::day_dir(shared_dir, &date_str);
        if !dir_exists(&day_dir)? {
            no_dir_dates.push(date);
            continue;
        }
        let bucket_path = micro_minutes::symbol_bucket_path(shared_dir, &date_str, stock.as_str(), DEFAULT_BUCKETS);
        if !collected_store::file_exists(&bucket_path)? {
            empty_summary_dates.push(date);
            continue;
        }
        candidate_files.push((date, collected_store::path_str(&bucket_path)?.to_owned()));
    }

    Ok(ScannedClosedDays { no_dir_dates, empty_summary_dates, candidate_files })
}

fn sql_string_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn sql_path_list(paths: &[String]) -> String {
    paths.iter().map(|path| sql_string_literal(path)).collect::<Vec<_>>().join(", ")
}

struct ValidatedFiles {
    valid: Vec<(KstDate, String)>,
    invalid_dates: Vec<KstDate>,
}

fn filter_valid_v1_files(conn: &Connection, candidates: &[(KstDate, String)]) -> Result<ValidatedFiles, String> {
    let all_paths: Vec<String> = candidates.iter().map(|(_, path)| path.clone()).collect();
    let path_list = sql_path_list(&all_paths);
    let version_key = sql_string_literal(METADATA_FORMAT_VERSION);
    let buckets_key = sql_string_literal(METADATA_BUCKETS);
    let sql = format!(
        "SELECT file_name, CAST(key AS VARCHAR) AS k, CAST(value AS VARCHAR) AS v \
         FROM parquet_kv_metadata([{path_list}]) \
         WHERE CAST(key AS VARCHAR) IN ({version_key}, {buckets_key})"
    );

    let mut meta_by_file: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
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

    let expected_version = FORMAT_VERSION.to_string();
    let expected_buckets = DEFAULT_BUCKETS.to_string();
    let mut valid = Vec::with_capacity(candidates.len());
    let mut invalid = Vec::new();
    for (date, path) in candidates {
        let is_valid = meta_by_file.get(path).is_some_and(|(version, buckets)| {
            version.as_deref() == Some(expected_version.as_str())
                && buckets.as_deref().is_none_or(|value| value == expected_buckets)
        });
        if is_valid {
            valid.push((*date, path.clone()));
        } else {
            invalid.push(*date);
        }
    }
    Ok(ValidatedFiles { valid, invalid_dates: invalid })
}

fn read_candidate_files(
    store: &CollectedStore,
    stock: StockCode,
    candidate_files: Vec<(KstDate, String)>,
    columns: SummaryColumns,
    no_dir_count: usize,
    max_raw_days: i64,
) -> Result<BTreeMap<KstDate, DaySummary>, SummaryLoadError> {
    let conn = store.connect().map_err(SummaryLoadError::Io)?;
    let ValidatedFiles { valid: valid_files, invalid_dates } = filter_valid_v1_files(&conn, &candidate_files).map_err(SummaryLoadError::Io)?;

    if (no_dir_count + invalid_dates.len()) as i64 > max_raw_days {
        return Err(SummaryLoadError::RawLimitExceeded);
    }

    let mut out = BTreeMap::new();
    for date in invalid_dates {
        out.insert(date, DaySummary::NoSummary);
    }
    if valid_files.is_empty() {
        return Ok(out);
    }

    let mut by_date: BTreeMap<KstDate, DaySummaryBuckets> = BTreeMap::new();
    let mut path_to_day: HashMap<String, (KstDate, i64)> = HashMap::with_capacity(valid_files.len());
    let mut valid_paths = Vec::with_capacity(valid_files.len());
    for (date, path) in valid_files {
        let day_start_sec = DayBounds::from_date(date).day_start_sec();
        by_date.insert(date, DaySummaryBuckets::default());
        path_to_day.insert(path.clone(), (date, day_start_sec));
        valid_paths.push(path);
    }

    let path_list = sql_path_list(&valid_paths);
    match columns {
        SummaryColumns::Ticks => query_ticks(&conn, &path_list, stock.as_str(), &path_to_day, &mut by_date).map_err(SummaryLoadError::Io)?,
        SummaryColumns::ProgramWithTicks => {
            query_program_with_ticks(&conn, &path_list, stock.as_str(), &path_to_day, &mut by_date).map_err(SummaryLoadError::Io)?
        }
        SummaryColumns::Brokers => {
            query_brokers(&conn, &path_list, stock.as_str(), &path_to_day, &mut by_date).map_err(SummaryLoadError::Io)?
        }
    }

    for (date, mut buckets) in by_date {
        buckets.ticks.sort_unstable_by_key(|bucket| bucket.minute_unix);
        buckets.program.sort_unstable_by_key(|bucket| bucket.minute_unix);
        buckets.brokers.sort_unstable_by_key(|bucket| bucket.minute_unix);
        out.insert(date, DaySummary::Ready(buckets));
    }
    Ok(out)
}

fn minute_unix_checked(day_start_sec: i64, minute: i64) -> Option<i64> {
    if !(0..MINUTES_PER_DAY as i64).contains(&minute) {
        return None;
    }
    Some(day_start_sec + minute * 60)
}

fn query_ticks(
    conn: &Connection,
    path_list: &str,
    stock_code: &str,
    path_to_day: &HashMap<String, (KstDate, i64)>,
    by_date: &mut BTreeMap<KstDate, DaySummaryBuckets>,
) -> Result<(), String> {
    let sql = format!(
        "SELECT filename, {COL_MINUTE}, {COL_TRADES}, {COL_BUY_VOLUME}, {COL_SELL_VOLUME}, \
                {COL_TOTAL_TRADED_WON}, {COL_WHALE_NET_WON}, {COL_LARGE_NET_WON}, \
                {COL_MID_NET_WON}, {COL_RETAIL_NET_WON} \
         FROM read_parquet([{path_list}], filename = true) \
         WHERE {COL_SYMBOL} = ? AND {COL_TRADES} > 0"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("체결 분 요약 질의 준비 실패: {e}"))?;
    let rows = stmt
        .query_map(params![stock_code], |row| {
            let filename: String = row.get(0)?;
            let minute: i64 = row.get(1)?;
            let trades: i64 = row.get(2)?;
            let buy_volume: i64 = row.get(3)?;
            let sell_volume: i64 = row.get(4)?;
            let total_traded_won: i64 = row.get(5)?;
            let whale_net_won: i64 = row.get(6)?;
            let large_net_won: i64 = row.get(7)?;
            let mid_net_won: i64 = row.get(8)?;
            let retail_net_won: i64 = row.get(9)?;
            Ok((filename, minute, trades, buy_volume, sell_volume, total_traded_won, whale_net_won, large_net_won, mid_net_won, retail_net_won))
        })
        .map_err(|e| format!("체결 분 요약 읽기 실패: {e}"))?;

    for row in rows {
        let (filename, minute, trades, buy_volume, sell_volume, total_traded_won, whale_net_won, large_net_won, mid_net_won, retail_net_won) =
            row.map_err(|e| format!("체결 분 요약 행 읽기 실패: {e}"))?;
        let Some(&(date, day_start_sec)) = path_to_day.get(&filename) else { continue };
        let Some(minute_unix) = minute_unix_checked(day_start_sec, minute) else { continue };
        if let Some(entry) = by_date.get_mut(&date) {
            entry.ticks.push(TickMinuteBucket {
                minute_unix,
                whale_won: i128::from(whale_net_won),
                large_won: i128::from(large_net_won),
                mid_won: i128::from(mid_net_won),
                retail_won: i128::from(retail_net_won),
                total_traded_won: total_traded_won.max(0) as u128,
                tick_count: trades.max(0) as u64,
                buy_vol: buy_volume.max(0) as u64,
                sell_vol: sell_volume.max(0) as u64,
            });
        }
    }
    Ok(())
}

fn query_program_with_ticks(
    conn: &Connection,
    path_list: &str,
    stock_code: &str,
    path_to_day: &HashMap<String, (KstDate, i64)>,
    by_date: &mut BTreeMap<KstDate, DaySummaryBuckets>,
) -> Result<(), String> {
    let sql = format!(
        "SELECT filename, {COL_MINUTE}, {COL_TRADES}, {COL_TOTAL_TRADED_WON}, \
                {COL_PROGRAM_NET_BUY_QTY}, {COL_PROGRAM_NET_BUY_MILLION_WON}, \
                {COL_PROGRAM_BUY_MILLION_WON}, {COL_PROGRAM_SELL_MILLION_WON} \
         FROM read_parquet([{path_list}], filename = true) \
         WHERE {COL_SYMBOL} = ? AND ({COL_TRADES} > 0 OR {COL_PROGRAM_NET_BUY_QTY} IS NOT NULL)"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("프로그램 분 요약 질의 준비 실패: {e}"))?;
    let rows = stmt
        .query_map(params![stock_code], |row| {
            let filename: String = row.get(0)?;
            let minute: i64 = row.get(1)?;
            let trades: i64 = row.get(2)?;
            let total_traded_won: i64 = row.get(3)?;
            let net_buy_qty: Option<i64> = row.get(4)?;
            let net_buy_million_won: Option<i64> = row.get(5)?;
            let buy_million_won: Option<i64> = row.get(6)?;
            let sell_million_won: Option<i64> = row.get(7)?;
            Ok((filename, minute, trades, total_traded_won, net_buy_qty, net_buy_million_won, buy_million_won, sell_million_won))
        })
        .map_err(|e| format!("프로그램 분 요약 읽기 실패: {e}"))?;

    for row in rows {
        let (filename, minute, trades, total_traded_won, net_buy_qty, net_buy_million_won, buy_million_won, sell_million_won) =
            row.map_err(|e| format!("프로그램 분 요약 행 읽기 실패: {e}"))?;
        let Some(&(date, day_start_sec)) = path_to_day.get(&filename) else { continue };
        let Some(minute_unix) = minute_unix_checked(day_start_sec, minute) else { continue };
        let Some(entry) = by_date.get_mut(&date) else { continue };
        if trades > 0 {
            entry.ticks.push(TickMinuteBucket {
                minute_unix,
                total_traded_won: total_traded_won.max(0) as u128,
                tick_count: trades as u64,
                ..TickMinuteBucket::default()
            });
        }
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
    Ok(())
}

fn query_brokers(
    conn: &Connection,
    path_list: &str,
    stock_code: &str,
    path_to_day: &HashMap<String, (KstDate, i64)>,
    by_date: &mut BTreeMap<KstDate, DaySummaryBuckets>,
) -> Result<(), String> {
    let sql = format!(
        "SELECT filename, {COL_MINUTE}, {COL_FOREIGN_EST_NET_QTY}, {COL_TOP5_FOREIGN_NET_QTY} \
         FROM read_parquet([{path_list}], filename = true) \
         WHERE {COL_SYMBOL} = ? AND {COL_TOP5_FOREIGN_NET_QTY} IS NOT NULL"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("거래원 분 요약 질의 준비 실패: {e}"))?;
    let rows = stmt
        .query_map(params![stock_code], |row| {
            let filename: String = row.get(0)?;
            let minute: i64 = row.get(1)?;
            let foreign_est_net_qty: Option<i64> = row.get(2)?;
            let top5_foreign_net_qty: i64 = row.get(3)?;
            Ok((filename, minute, foreign_est_net_qty, top5_foreign_net_qty))
        })
        .map_err(|e| format!("거래원 분 요약 읽기 실패: {e}"))?;

    for row in rows {
        let (filename, minute, foreign_est_net_qty, top5_foreign_net_qty) =
            row.map_err(|e| format!("거래원 분 요약 행 읽기 실패: {e}"))?;
        let Some(&(date, day_start_sec)) = path_to_day.get(&filename) else { continue };
        let Some(minute_unix) = minute_unix_checked(day_start_sec, minute) else { continue };
        if let Some(entry) = by_date.get_mut(&date) {
            entry.brokers.push(BrokerMinuteBucket {
                minute_unix,
                foreign_est_net_qty,
                top5_foreign_net_qty,
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;
    use crate::shared_data::micro_minutes::MicroMinuteRow;

    fn write_summary_parquet(
        shared_dir: &Path,
        date: KstDate,
        symbol: &str,
        rows: &[MicroMinuteRow],
        format_version: Option<&str>,
    ) {
        let date_str = format_yyyymmdd(date);
        let bucket_path = micro_minutes::symbol_bucket_path(shared_dir, &date_str, symbol, DEFAULT_BUCKETS);
        std::fs::create_dir_all(bucket_path.parent().unwrap()).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(&format!(
            "CREATE TABLE rows (
                {COL_SYMBOL} VARCHAR NOT NULL,
                {COL_MINUTE} INTEGER NOT NULL,
                {COL_TRADES} BIGINT NOT NULL,
                {COL_BUY_VOLUME} BIGINT NOT NULL,
                {COL_SELL_VOLUME} BIGINT NOT NULL,
                {COL_TOTAL_TRADED_WON} BIGINT NOT NULL,
                {COL_WHALE_NET_WON} BIGINT NOT NULL,
                {COL_LARGE_NET_WON} BIGINT NOT NULL,
                {COL_MID_NET_WON} BIGINT NOT NULL,
                {COL_RETAIL_NET_WON} BIGINT NOT NULL,
                {COL_PROGRAM_NET_BUY_QTY} BIGINT,
                {COL_PROGRAM_NET_BUY_MILLION_WON} BIGINT,
                {COL_PROGRAM_BUY_MILLION_WON} BIGINT,
                {COL_PROGRAM_SELL_MILLION_WON} BIGINT,
                {COL_FOREIGN_EST_NET_QTY} BIGINT,
                {COL_TOP5_FOREIGN_NET_QTY} BIGINT
            )"
        ))
        .unwrap();

        let mut appender = conn.appender("rows").unwrap();
        for row in rows {
            let (p_qty, p_net_m, p_buy_m, p_sell_m) = match row.program {
                Some(p) => (Some(p.net_buy_qty), Some(p.net_buy_million_won), Some(p.buy_million_won), Some(p.sell_million_won)),
                None => (None, None, None, None),
            };
            let (b_est, b_top5) = match row.broker {
                Some(b) => (b.foreign_est_net_qty, Some(b.top5_foreign_net_qty)),
                None => (None, None),
            };
            appender
                .append_row(params![
                    row.symbol,
                    row.minute,
                    row.tick.trades,
                    row.tick.buy_volume,
                    row.tick.sell_volume,
                    row.tick.total_traded_won,
                    row.tick.whale_net_won,
                    row.tick.large_net_won,
                    row.tick.mid_net_won,
                    row.tick.retail_net_won,
                    p_qty,
                    p_net_m,
                    p_buy_m,
                    p_sell_m,
                    b_est,
                    b_top5,
                ])
                .unwrap();
        }
        appender.flush().unwrap();
        drop(appender);

        let path_sql = sql_string_literal(bucket_path.to_str().unwrap());
        let kv_clause = match format_version {
            Some(version) => format!(
                ", KV_METADATA {{ '{}': '{}', '{}': '{}' }}",
                METADATA_FORMAT_VERSION, version, METADATA_BUCKETS, DEFAULT_BUCKETS
            ),
            None => String::new(),
        };
        conn.execute_batch(&format!(
            "COPY (SELECT * FROM rows ORDER BY {COL_SYMBOL}, {COL_MINUTE}) TO {path_sql} (FORMAT PARQUET, COMPRESSION ZSTD{kv_clause})"
        ))
        .unwrap();
    }

    fn sample_row(symbol: &str, minute: i32) -> MicroMinuteRow {
        MicroMinuteRow {
            symbol: symbol.to_owned(),
            minute,
            tick: micro_minutes::TickMinuteSummary {
                trades: 3,
                buy_volume: 1500,
                sell_volume: 500,
                total_traded_won: 200_000_000,
                whale_net_won: 150_000_000,
                large_net_won: -50_000_000,
                mid_net_won: 0,
                retail_net_won: 0,
            },
            program: Some(micro_minutes::ProgramMinuteSummary::from_raw(300, 25, 40, 15)),
            broker: Some(micro_minutes::BrokerMinuteSummary {
                foreign_est_net_qty: Some(400),
                top5_foreign_net_qty: 250,
            }),
        }
    }

    #[tokio::test]
    async fn reads_multiple_days_in_single_query_and_filters_invalid_versions() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(CollectedStore::new());
        let stock = StockCode::parse("005930").unwrap();
        let d1 = KstDate::new(2026, 11, 20).unwrap();
        let d2 = KstDate::new(2026, 11, 21).unwrap();
        let d3 = KstDate::new(2026, 11, 22).unwrap();
        let d4 = KstDate::new(2026, 11, 23).unwrap();

        write_summary_parquet(tmp.path(), d1, "005930", &[sample_row("005930", 540), sample_row("005930", 541)], Some("1"));
        write_summary_parquet(tmp.path(), d2, "005930", &[sample_row("005930", 545)], Some("2"));
        write_summary_parquet(tmp.path(), d3, "005930", &[sample_row("005930", 550)], None);
        std::fs::create_dir_all(micro_minutes::day_dir(tmp.path(), &format_yyyymmdd(d4))).unwrap();

        let counter = AtomicU64::new(0);
        let result = load_closed_summaries(&store, Some(tmp.path()), stock, &[d1, d2, d3, d4], SummaryColumns::Ticks, 31, &counter)
            .await
            .unwrap();

        assert_eq!(counter.load(Ordering::Relaxed), 1);
        match result.get(&d1).unwrap() {
            DaySummary::Ready(buckets) => assert_eq!(buckets.ticks.len(), 2),
            DaySummary::NoSummary => panic!("d1 should be ready"),
        }
        assert!(matches!(result.get(&d2).unwrap(), DaySummary::NoSummary));
        assert!(matches!(result.get(&d3).unwrap(), DaySummary::NoSummary));
        match result.get(&d4).unwrap() {
            DaySummary::Ready(buckets) => assert!(buckets.ticks.is_empty()),
            DaySummary::NoSummary => panic!("d4 with empty summary dir should be ready"),
        }
    }

    #[tokio::test]
    async fn enforces_raw_fallback_limit_including_invalid_version_files() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(CollectedStore::new());
        let stock = StockCode::parse("005930").unwrap();
        let d1 = KstDate::new(2026, 11, 20).unwrap();
        let d2 = KstDate::new(2026, 11, 21).unwrap();
        let d3 = KstDate::new(2026, 11, 22).unwrap();

        write_summary_parquet(tmp.path(), d1, "005930", &[sample_row("005930", 540)], Some("2"));

        let counter = AtomicU64::new(0);
        let err = load_closed_summaries(&store, Some(tmp.path()), stock, &[d1, d2, d3], SummaryColumns::Ticks, 2, &counter)
            .await
            .unwrap_err();
        assert!(matches!(err, SummaryLoadError::RawLimitExceeded));
    }

    #[tokio::test]
    #[ignore]
    async fn bench_250_days_single_stock_1m_summary_read() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(CollectedStore::new());
        let stock = StockCode::parse("005930").unwrap();
        let start = KstDate::new(2026, 1, 1).unwrap();
        let dates: Vec<KstDate> = (0..250).map(|offset| start.add_days(offset)).collect();

        let template_rows: Vec<MicroMinuteRow> = (540..930)
            .map(|minute| sample_row("005930", minute))
            .collect();
        let first_date = dates[0];
        write_summary_parquet(tmp.path(), first_date, "005930", &template_rows, Some("1"));
        let first_path = micro_minutes::symbol_bucket_path(tmp.path(), &format_yyyymmdd(first_date), "005930", DEFAULT_BUCKETS);
        for &date in &dates[1..] {
            let dest = micro_minutes::symbol_bucket_path(tmp.path(), &format_yyyymmdd(date), "005930", DEFAULT_BUCKETS);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::copy(&first_path, &dest).unwrap();
        }

        let counter = AtomicU64::new(0);
        let started = Instant::now();
        let result = load_closed_summaries(&store, Some(tmp.path()), stock, &dates, SummaryColumns::Ticks, 31, &counter)
            .await
            .unwrap();
        let elapsed = started.elapsed();

        let total_minutes: usize = result
            .values()
            .map(|day| match day {
                DaySummary::Ready(buckets) => buckets.ticks.len(),
                DaySummary::NoSummary => 0,
            })
            .sum();
        println!("250-day 1m summary read: {:.1} ms ({total_minutes} minute buckets, {} query)", elapsed.as_secs_f64() * 1000.0, counter.load(Ordering::Relaxed));
        assert_eq!(counter.load(Ordering::Relaxed), 1);
        assert_eq!(total_minutes, 250 * 390);
        assert!(elapsed.as_secs_f64() <= 0.5, "250일 1분 읽기 시간이 0.5초를 넘었습니다: {:.3}s", elapsed.as_secs_f64());
    }
}
