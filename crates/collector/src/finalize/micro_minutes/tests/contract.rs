use std::collections::BTreeMap;
use std::fs::{self, File};

use domain::{KstDate, KstTime, StockCode, TimeOfDay};
use parquet::basic::{Compression, Encoding};
use parquet::file::reader::{FileReader, SerializedFileReader};
use browser_contract::BrokerDaySource;
use server::collected::Collected;
use server::collected_store::CollectedStore;
use server::micro_series::{bucket_brokers_by_minute, bucket_program_by_minute, bucket_ticks_by_minute};
use shared_data::CollectorPaths;
use shared_data::micro_minutes::{
    self, METADATA_BUCKET, METADATA_BUCKETS, METADATA_FORMAT_VERSION, MicroMinuteRow,
};
use tempfile::tempdir;

use super::*;
use crate::finalize::{Options, finalize_day_with_shared};
use crate::raw_write::{RawLine, RawWriter};

#[test]
fn micro_minutes_matches_server_bucketing_and_contract() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    finalize_synthetic_day(&data, &shared, DATE_1, micro_minutes::DEFAULT_BUCKETS);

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
                if micro_minutes::is_delta_encoded(col_name) {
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
    assert!(!all_rows.contains_key(UNPLANNED_STOCK));

    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let collected = Collected::new(CollectedStore::new());
    let paths = CollectorPaths::new(Some(data.clone()), Some(shared.clone()));
    let kst_date = KstDate::parse_yyyymmdd(&date_str).unwrap();
    let now = KstTime::from_kst_civil(kst_date, TimeOfDay::hms(21, 0, 0).unwrap());

    for code in [FULL_STOCK, TRADE_ONLY_STOCK, SILENT_STOCK, UNPLANNED_STOCK] {
        let stock = StockCode::parse(code).unwrap();
        let (raw_ticks, raw_programs, raw_brokers) = runtime.block_on(async {
            let ticks = collected.ticks_day(paths.clone(), stock, kst_date, &date_str, None, now).await.unwrap();
            let programs = collected.program_day(paths.clone(), stock, kst_date, &date_str, None, now).await.unwrap();
            let brokers = collected.broker_day(paths.clone(), stock, kst_date, &date_str, None, now).await.unwrap();
            if code == UNPLANNED_STOCK {
                assert_eq!(ticks.source, BrokerDaySource::None);
                assert_eq!(programs.source, BrokerDaySource::None);
                assert_eq!(brokers.source, BrokerDaySource::None);
            }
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
fn day_without_plan_emits_no_rows_matching_collected() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    emit_synthetic_day_with_plan(&data, DATE_1, false);

    assert!(finalize_day_with_shared(&day_options(&data, DATE_1, 8), &shared).unwrap().passed);

    let day_dir = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    assert!(day_dir.is_dir());
    assert!(read_all_rows_in_day(&day_dir).is_empty());
}

#[test]
fn synthetic_full_day_summary_size_stays_compact() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let stock_count = 6usize;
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
        spill_budget_bytes: 8 << 20,
        ..day_options(&data, DATE_1, micro_minutes::DEFAULT_BUCKETS)
    };
    assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);

    let day_dir = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let by_symbol = read_all_rows_in_day(&day_dir);
    let total_rows: u64 = by_symbol.values().map(|rows| rows.len() as u64).sum();
    let total_bytes: u64 = fs::read_dir(&day_dir)
        .unwrap()
        .map(|entry| entry.unwrap().metadata().unwrap().len())
        .sum();
    assert_eq!(by_symbol.len(), stock_count);
    assert_eq!(total_rows, (stock_count * minutes_per_stock) as u64);
    let bytes_per_stock = total_bytes / stock_count as u64;
    assert!(bytes_per_stock < 64 * 1024);
}
