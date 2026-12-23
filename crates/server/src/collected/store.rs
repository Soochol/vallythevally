use std::collections::HashSet;
use std::path::{Path, PathBuf};

use domain::KstDate;
use duckdb::params;

use crate::collected_store::{CollectedStore, bucket_file_name, files_exist, path_str};
use crate::clock::kst;

use super::kind::{CollectedKind, FidValues};

pub(super) struct StoreDay<V> {
    pub snapshots: Vec<V>,
    pub gaps: Vec<[i64; 2]>,
}

pub(super) struct PreparedDay {
    pub targets: Vec<(String, PathBuf)>,
    pub gaps: Vec<[i64; 2]>,
}

pub(super) fn prepare_day<K: CollectedKind>(
    day_dir: &Path,
    stock_code: &str,
    buckets: u64,
    gaps_ms: &[(i64, i64)],
) -> Result<PreparedDay, String> {
    let symbols = K::store_symbols(stock_code);
    let gaps = gaps_to_seconds(gaps_ms);
    let candidates: Vec<(String, PathBuf)> = symbols
        .into_iter()
        .map(|symbol| {
            let bucket_file = bucket_file_name(&symbol, buckets);
            let path = day_dir.join(K::TYPE_CODE).join(&bucket_file);
            (symbol, path)
        })
        .collect();
    let candidate_refs: Vec<&Path> = candidates.iter().map(|(_, path)| path.as_path()).collect();
    let exists_results = files_exist(&candidate_refs);
    let mut targets: Vec<(String, PathBuf)> = Vec::with_capacity(candidates.len());
    for ((symbol, path), exists) in candidates.into_iter().zip(exists_results) {
        if exists? {
            targets.push((symbol, path));
        }
    }
    Ok(PreparedDay { targets, gaps })
}

pub(super) fn query_prepared_day<K: CollectedKind>(
    store: &CollectedStore,
    prepared: &PreparedDay,
    date: KstDate,
    stock_code: &str,
) -> Result<StoreDay<K::View>, String> {
    let gaps = prepared.gaps.clone();
    if prepared.targets.is_empty() {
        return Ok(StoreDay { snapshots: Vec::new(), gaps });
    }
    let snapshots = store.read(|conn| query_snapshots::<K>(conn, &prepared.targets, date, stock_code))?;
    Ok(StoreDay { snapshots, gaps })
}

fn query_snapshots<K: CollectedKind>(conn: &duckdb::Connection, targets: &[(String, PathBuf)], date: KstDate, stock_code: &str) -> Result<Vec<K::View>, String> {
    let day_start_ms = kst(date, 0, 0, 0).unix() * 1000;
    let day_end_ms = day_start_ms + 86_400_000;
    let fids = K::fids();
    let plus_fids = K::plus_sign_fids();
    let mut ordered: Vec<(i64, i64, K::View)> = Vec::new();
    let mut skipped: u64 = 0;
    for (symbol, path) in targets {
        let path_text = path_str(path)?;
        let columns = parquet_columns(conn, path_text)?;
        let active_fids: Vec<u32> = fids
            .iter()
            .copied()
            .filter(|fid| columns.contains(&format!("f{fid}")))
            .collect();
        let active_plus: Vec<u32> = plus_fids
            .iter()
            .copied()
            .filter(|fid| active_fids.contains(fid) && columns.contains(&format!("f{fid}_plus")))
            .collect();
        let sql = build_query(fids, &active_fids, &active_plus);
        let mut stmt = conn.prepare(&sql).map_err(|e| format!("시세 저장소 조회 준비 실패: {e}"))?;
        let mut raw_rows = stmt
            .query(params![path_text, symbol, day_start_ms, day_end_ms])
            .map_err(|e| format!("시세 저장소 조회 실행 실패({path_text}): {e}"))?;
        while let Some(row) = raw_rows.next().map_err(|e| format!("시세 저장소 행 읽기 실패({path_text}): {e}"))? {
            let recv_ms = row.get::<_, i64>(0).map_err(|e| format!("recv_ms 읽기 실패({path_text}): {e}"))?;
            let row_number = row.get::<_, i64>(1).map_err(|e| format!("file_row_number 읽기 실패({path_text}): {e}"))?;
            let mut values = Vec::with_capacity(fids.len());
            for index in 0..fids.len() {
                let value = row.get::<_, Option<String>>(index + 2).map_err(|e| format!("FID 열 읽기 실패({path_text}): {e}"))?;
                values.push(value);
            }
            let fid_values = FidValues::new(fids, &values);
            let Some(view) = K::decode_store(symbol, recv_ms, &fid_values) else {
                skipped += 1;
                continue;
            };
            ordered.push((recv_ms, row_number, view));
        }
    }
    if targets.len() > 1 {
        ordered.sort_by_key(|(recv_ms, row_number, _)| (*recv_ms, *row_number));
    }
    if skipped > 0 {
        tracing::warn!(type_code = K::TYPE_CODE, symbol = %stock_code, skipped, "시세 저장소 행을 읽지 못해 건너뛰었습니다");
    }
    Ok(ordered.into_iter().map(|(_, _, view)| view).collect())
}

fn parquet_columns(conn: &duckdb::Connection, path_text: &str) -> Result<HashSet<String>, String> {
    let mut stmt = conn
        .prepare("SELECT name FROM parquet_schema($1)")
        .map_err(|e| format!("Parquet 스키마 조회 준비 실패({path_text}): {e}"))?;
    let mut rows = stmt
        .query(params![path_text])
        .map_err(|e| format!("Parquet 스키마 조회 실행 실패({path_text}): {e}"))?;
    let mut cols = HashSet::new();
    while let Some(row) = rows.next().map_err(|e| format!("Parquet 스키마 행 읽기 실패({path_text}): {e}"))? {
        if let Some(name) = row
            .get::<_, Option<String>>(0)
            .map_err(|e| format!("Parquet 스키마 열 읽기 실패({path_text}): {e}"))?
        {
            cols.insert(name);
        }
    }
    Ok(cols)
}

fn build_query(fids: &[u32], active_fids: &[u32], plus_sign_fids: &[u32]) -> String {
    let mut cols = String::from("recv_ms, file_row_number");
    for fid in fids {
        if !active_fids.contains(fid) {
            cols.push_str(", CAST(NULL AS VARCHAR)");
        } else if plus_sign_fids.contains(fid) {
            cols.push_str(&format!(
                ", CASE WHEN f{fid}_plus AND f{fid} IS NOT NULL THEN '+' || CAST(f{fid} AS VARCHAR) ELSE CAST(f{fid} AS VARCHAR) END"
            ));
        } else {
            cols.push_str(&format!(", CAST(f{fid} AS VARCHAR)"));
        }
    }
    format!(
        "SELECT {cols} FROM read_parquet($1, file_row_number = true) WHERE symbol = $2 AND recv_ms >= $3 AND recv_ms < $4 ORDER BY recv_ms ASC, file_row_number ASC"
    )
}

fn gaps_to_seconds(gaps_ms: &[(i64, i64)]) -> Vec<[i64; 2]> {
    let mut intervals: Vec<[i64; 2]> = gaps_ms
        .iter()
        .map(|&(from_ms, to_ms)| [from_ms.div_euclid(1000), to_ms.div_euclid(1000)])
        .filter(|&[from, to]| to > from)
        .collect();
    intervals.sort_unstable();
    let mut merged: Vec<[i64; 2]> = Vec::with_capacity(intervals.len());
    for interval in intervals {
        if let Some(last) = merged.last_mut()
            && interval[0] <= last[1]
        {
            last[1] = last[1].max(interval[1]);
        } else {
            merged.push(interval);
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collected::kind::ProgramFlow;

    #[test]
    fn query_snapshots_propagates_parquet_schema_error_on_corrupted_file() {
        let tmp = tempfile::tempdir().unwrap();
        let bad_path = tmp.path().join("000.parquet");
        std::fs::write(&bad_path, b"not-a-parquet-file").unwrap();
        let conn = duckdb::Connection::open_in_memory().unwrap();
        let date = KstDate::new(2026, 11, 23).unwrap();
        let err = query_snapshots::<ProgramFlow>(&conn, &[("005930".to_owned(), bad_path)], date, "005930")
            .expect_err("corrupted parquet must fail");
        assert!(err.contains("Parquet 스키마"), "{err}");
    }

    #[test]
    fn query_snapshots_succeeds_when_valid_parquet_omits_optional_plus_column() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("000.parquet");
        let conn = duckdb::Connection::open_in_memory().unwrap();
        let date = KstDate::new(2026, 11, 23).unwrap();
        let recv_ms = kst(date, 9, 5, 0).unix() * 1000;
        let path_text = path.to_str().unwrap().replace('\'', "''");
        conn.execute_batch(&format!(
            "COPY (SELECT '005930' AS symbol, {recv_ms}::BIGINT AS recv_ms, '090500' AS f20, 70000::BIGINT AS f10, 10::BIGINT AS f202, 5::BIGINT AS f204, 20::BIGINT AS f206, 10::BIGINT AS f208, 10::BIGINT AS f210, 1::BIGINT AS f211, 2::BIGINT AS f212, 3::BIGINT AS f213) TO '{path_text}' (FORMAT parquet)"
        ))
        .unwrap();
        let rows = query_snapshots::<ProgramFlow>(&conn, &[("005930".to_owned(), path)], date, "005930").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].price_won, Some(70_000));
        assert_eq!(rows[0].net_buy_qty, 10);
    }
}
