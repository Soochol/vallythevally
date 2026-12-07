use std::fs;
use std::io;
use std::sync::Arc;

use arrow_array::{Int64Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema};
use domain::{KstDate, KstTime, StockCode, TimeOfDay};
use serde_json::json;
use server::collected::Collected;
use server::collected_store::CollectedStore;
use server::micro_series::{bucket_brokers_by_minute, bucket_program_by_minute};
use server::shared_data::CollectorPaths;
use server::shared_data::micro_minutes::{
    self, BrokerMinuteSummary, MicroMinuteRow, ProgramMinuteSummary, TickMinuteSummary,
};
use tempfile::tempdir;

use super::*;
use crate::finalize::complete::COMPLETE_FILE_NAME;
use crate::finalize::micro_minutes::scan::LatestByRecvMs;
use crate::finalize::micro_minutes::storage::{append_spill_rows, finalize_output_bucket, spill_file_path};
use crate::finalize::micro_minutes::write_micro_minutes;
use crate::finalize::store_dir;

fn program_schema() -> Arc<Schema> {
    Arc::new(Schema::new(vec![
        Field::new("symbol", DataType::Utf8, false),
        Field::new("recv_ms", DataType::Int64, false),
        Field::new("f20", DataType::Utf8, true),
        Field::new("f204", DataType::Int64, true),
        Field::new("f208", DataType::Int64, true),
        Field::new("f210", DataType::Int64, true),
        Field::new("f212", DataType::Int64, true),
    ]))
}

fn broker_schema() -> Arc<Schema> {
    Arc::new(Schema::new(vec![
        Field::new("symbol", DataType::Utf8, false),
        Field::new("recv_ms", DataType::Int64, false),
        Field::new("f267", DataType::Int64, true),
        Field::new("f141", DataType::Utf8, true),
        Field::new("f146", DataType::Utf8, true),
        Field::new("f161", DataType::Int64, true),
        Field::new("f151", DataType::Utf8, true),
        Field::new("f156", DataType::Utf8, true),
        Field::new("f171", DataType::Int64, true),
    ]))
}

#[test]
fn ignores_parquet_files_outside_verify_buckets_and_rejects_mixed_bucket_duplicates() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let raw_buckets = 4usize;
    finalize_synthetic_day(&data, &shared, DATE_1, raw_buckets);

    let day_dir = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let baseline = read_all_rows_in_day(&day_dir);

    let full_bucket = crate::finalize::bucket_of(&format!("{FULL_STOCK}_AL"), raw_buckets);
    let trade_dir = store_dir(&data, DATE_1).join("0B");
    let source_parquet = trade_dir.join(format!("{full_bucket:03}.parquet"));
    assert!(source_parquet.is_file());

    fs::copy(&source_parquet, trade_dir.join(format!("{raw_buckets:03}.parquet"))).unwrap();
    fs::copy(&source_parquet, trade_dir.join("extra.parquet")).unwrap();
    fs::copy(&source_parquet, trade_dir.join("0.parquet")).unwrap();

    write_micro_minutes(&data, &shared, DATE_1, 2, raw_buckets).unwrap();
    assert_eq!(read_all_rows_in_day(&day_dir), baseline);

    let sentinel = day_dir.join("keep.sentinel");
    fs::write(&sentinel, b"preserved").unwrap();
    let other_bucket = (full_bucket + 1) % raw_buckets;
    let duplicate_parquet = trade_dir.join(format!("{other_bucket:03}.parquet"));
    fs::copy(&source_parquet, &duplicate_parquet).unwrap();

    let err = write_micro_minutes(&data, &shared, DATE_1, 2, raw_buckets).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    assert_eq!(fs::read(&sentinel).unwrap(), b"preserved");
    assert!(!micro_minutes::day_dir(&shared, &format!(".{DATE_1}.tmp-{}", std::process::id())).exists());

    fs::remove_file(&duplicate_parquet).unwrap();
    fs::write(
        store_dir(&data, DATE_1).join(COMPLETE_FILE_NAME),
        json!({"format_version": 1, "date": DATE_1, "verify": {"passed": true, "buckets": 0}, "stocks": []}).to_string(),
    )
    .unwrap();
    let zero_buckets_err = write_micro_minutes(&data, &shared, DATE_1, 2, raw_buckets).unwrap_err();
    assert_eq!(zero_buckets_err.kind(), io::ErrorKind::InvalidData);
}

#[test]
fn rejects_non_overlapping_row_in_wrong_raw_bucket_file() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let raw_buckets = 4usize;
    finalize_synthetic_day(&data, &shared, DATE_1, raw_buckets);

    let day_dir = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let sentinel = day_dir.join("before.marker");
    fs::write(&sentinel, b"intact").unwrap();

    let item = format!("{FULL_STOCK}_AL");
    let expected_bucket = crate::finalize::bucket_of(&item, raw_buckets);
    let wrong_bucket = (expected_bucket + 1) % raw_buckets;

    let schema = program_schema();
    let batch = RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(StringArray::from(vec![item.as_str()])),
            Arc::new(Int64Array::from(vec![at_ms(DATE_1, 9, 7, 10)])),
            Arc::new(StringArray::from(vec![Some("090710")])),
            Arc::new(Int64Array::from(vec![Some(10)])),
            Arc::new(Int64Array::from(vec![Some(20)])),
            Arc::new(Int64Array::from(vec![Some(100)])),
            Arc::new(Int64Array::from(vec![Some(10)])),
        ],
    )
    .unwrap();
    let wrong_path = store_dir(&data, DATE_1).join("0w").join(format!("{wrong_bucket:03}.parquet"));
    write_parquet_batch(&wrong_path, schema, &batch);

    let err = write_micro_minutes(&data, &shared, DATE_1, 2, raw_buckets).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    assert_eq!(fs::read(&sentinel).unwrap(), b"intact");
}

#[test]
fn finalize_output_bucket_rejects_duplicate_symbol_minute_spill_rows() {
    let dir = tempdir().unwrap();
    let spill_dir = dir.path().join("spill");
    let out_dir = dir.path().join("out");
    fs::create_dir_all(&spill_dir).unwrap();
    fs::create_dir_all(&out_dir).unwrap();

    let row = MicroMinuteRow {
        symbol: FULL_STOCK.to_owned(),
        minute: 540,
        tick: TickMinuteSummary { trades: 1, ..TickMinuteSummary::default() },
        program: None,
        broker: None,
    };
    append_spill_rows(&spill_file_path(&spill_dir, 0, 0), std::slice::from_ref(&row)).unwrap();
    append_spill_rows(&spill_file_path(&spill_dir, 1, 0), std::slice::from_ref(&row)).unwrap();

    let err = finalize_output_bucket(&spill_dir, 2, &out_dir, 0, 4, &|_| Ok(())).err().unwrap();
    assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    assert!(!out_dir.join(micro_minutes::bucket_file_name(0)).exists());
}

#[test]
fn scan_programs_and_brokers_pick_latest_by_recv_ms_on_unsorted_parquet() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let raw_buckets = 4usize;
    finalize_synthetic_day(&data, &shared, DATE_1, raw_buckets);

    let item = format!("{FULL_STOCK}_AL");
    let bucket = crate::finalize::bucket_of(&item, raw_buckets);
    let bucket_name = format!("{bucket:03}.parquet");

    let prog_schema = program_schema();
    let program_batch = RecordBatch::try_new(
        prog_schema.clone(),
        vec![
            Arc::new(StringArray::from(vec![item.as_str(), item.as_str()])),
            Arc::new(Int64Array::from(vec![at_ms(DATE_1, 9, 0, 50), at_ms(DATE_1, 9, 0, 10)])),
            Arc::new(StringArray::from(vec![Some("090050"), Some("090010")])),
            Arc::new(Int64Array::from(vec![Some(30), Some(10)])),
            Arc::new(Int64Array::from(vec![Some(80), Some(25)])),
            Arc::new(Int64Array::from(vec![Some(500), Some(150)])),
            Arc::new(Int64Array::from(vec![Some(48), Some(15)])),
        ],
    )
    .unwrap();
    write_parquet_batch(&store_dir(&data, DATE_1).join("0w").join(&bucket_name), prog_schema, &program_batch);

    let brk_schema = broker_schema();
    let broker_batch = RecordBatch::try_new(
        brk_schema.clone(),
        vec![
            Arc::new(StringArray::from(vec![item.as_str(), item.as_str(), item.as_str()])),
            Arc::new(Int64Array::from(vec![
                at_ms(DATE_1, 9, 0, 45),
                at_ms(DATE_1, 9, 0, 30),
                at_ms(DATE_1, 9, 0, 15),
            ])),
            Arc::new(Int64Array::from(vec![None, Some(1_200), Some(500)])),
            Arc::new(StringArray::from(vec![Some("모간스탠리"), Some("모간스탠리"), Some("모간스탠리")])),
            Arc::new(StringArray::from(vec![Some("036"), Some("036"), Some("036")])),
            Arc::new(Int64Array::from(vec![Some(200), Some(300), Some(400)])),
            Arc::new(StringArray::from(vec![Some("JP모간"), Some("JP모간"), Some("JP모간")])),
            Arc::new(StringArray::from(vec![Some("033"), Some("033"), Some("033")])),
            Arc::new(Int64Array::from(vec![Some(1_100), Some(900), Some(500)])),
        ],
    )
    .unwrap();
    write_parquet_batch(&store_dir(&data, DATE_1).join("0F").join(&bucket_name), brk_schema, &broker_batch);

    write_micro_minutes(&data, &shared, DATE_1, 2, raw_buckets).unwrap();
    let rows = read_all_rows_in_day(&micro_minutes::day_dir(&shared, &DATE_1.to_string()));
    let minute_540 = rows[FULL_STOCK].iter().find(|row| row.minute == 540).unwrap();

    assert_eq!(
        minute_540.program,
        Some(ProgramMinuteSummary {
            net_buy_qty: 500,
            net_buy_million_won: 48,
            buy_million_won: 80,
            sell_million_won: 30,
        })
    );
    assert_eq!(
        minute_540.broker,
        Some(BrokerMinuteSummary {
            foreign_est_net_qty: Some(1_200),
            top5_foreign_net_qty: 900,
        })
    );

    let date_str = DATE_1.to_string();
    let kst_date = KstDate::parse_yyyymmdd(&date_str).unwrap();
    let now = KstTime::from_kst_civil(kst_date, TimeOfDay::hms(21, 0, 0).unwrap());
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let collected = Collected::new(CollectedStore::new());
    let paths = CollectorPaths::new(Some(data.clone()), Some(shared.clone()));
    let stock = StockCode::parse(FULL_STOCK).unwrap();
    let (raw_programs, raw_brokers) = runtime.block_on(async {
        let programs = collected.program_day(paths.clone(), stock, kst_date, &date_str, None, now).await.unwrap();
        let brokers = collected.broker_day(paths.clone(), stock, kst_date, &date_str, None, now).await.unwrap();
        (programs.snapshots, brokers.snapshots)
    });
    let (_, actual_programs, actual_brokers) = summary_to_buckets(kst_date, &rows[FULL_STOCK]);
    assert_eq!(actual_programs, bucket_program_by_minute(kst_date, &raw_programs));
    assert_eq!(actual_brokers, bucket_brokers_by_minute(kst_date, &raw_brokers));
}

#[test]
fn latest_by_recv_ms_skips_computation_for_older_rows() {
    let mut slot = None;
    let mut calls = 0usize;

    LatestByRecvMs::update(&mut slot, 200, || {
        calls += 1;
        20
    });
    LatestByRecvMs::update(&mut slot, 100, || {
        calls += 1;
        10
    });
    LatestByRecvMs::update(&mut slot, 200, || {
        calls += 1;
        21
    });
    LatestByRecvMs::update(&mut slot, 300, || {
        calls += 1;
        30
    });

    assert_eq!(calls, 3);
    assert_eq!(slot.as_ref().map(|entry| (entry.recv_ms, entry.value)), Some((300, 30)));
}

#[test]
fn micro_minutes_ignores_unused_raw_files_and_gaps_in_complete_json() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let raw_buckets = 4usize;
    finalize_synthetic_day(&data, &shared, DATE_1, raw_buckets);

    let complete_path = store_dir(&data, DATE_1).join(COMPLETE_FILE_NAME);
    let mut complete: serde_json::Value = serde_json::from_slice(&fs::read(&complete_path).unwrap()).unwrap();
    complete["raw_files"] = json!(["changed-shape"]);
    if let Some(stocks) = complete["stocks"].as_array_mut() {
        for stock in stocks {
            stock["gaps"] = json!("changed-shape");
        }
    }
    fs::write(&complete_path, complete.to_string()).unwrap();

    let report = write_micro_minutes(&data, &shared, DATE_1, 2, raw_buckets).unwrap();
    assert!(report.rows > 0);
}

fn trade_schema() -> Arc<Schema> {
    Arc::new(Schema::new(vec![
        Field::new("symbol", DataType::Utf8, false),
        Field::new("recv_ms", DataType::Int64, true),
        Field::new("f20", DataType::Utf8, true),
        Field::new("f10", DataType::Int64, true),
        Field::new("f15", DataType::Int64, true),
    ]))
}

fn symbol_only_schema() -> Arc<Schema> {
    Arc::new(Schema::new(vec![Field::new("symbol", DataType::Utf8, false)]))
}

#[test]
fn rejects_misplaced_symbol_even_when_payload_columns_are_null_or_missing() {
    let raw_buckets = 4usize;
    let item = format!("{FULL_STOCK}_AL");
    let expected_bucket = crate::finalize::bucket_of(&item, raw_buckets);
    let wrong_bucket = (expected_bucket + 1) % raw_buckets;
    let wrong_file = format!("{wrong_bucket:03}.parquet");

    let cases: Vec<(&str, Arc<Schema>, RecordBatch)> = vec![
        (
            "0B",
            trade_schema(),
            RecordBatch::try_new(
                trade_schema(),
                vec![
                    Arc::new(StringArray::from(vec![item.as_str()])),
                    Arc::new(Int64Array::from(vec![Some(at_ms(DATE_1, 9, 0, 5))])),
                    Arc::new(StringArray::from(vec![None::<&str>])),
                    Arc::new(Int64Array::from(vec![None::<i64>])),
                    Arc::new(Int64Array::from(vec![None::<i64>])),
                ],
            )
            .unwrap(),
        ),
        (
            "0B",
            symbol_only_schema(),
            RecordBatch::try_new(symbol_only_schema(), vec![Arc::new(StringArray::from(vec![item.as_str()]))]).unwrap(),
        ),
        (
            "0w",
            program_schema(),
            RecordBatch::try_new(
                program_schema(),
                vec![
                    Arc::new(StringArray::from(vec![item.as_str()])),
                    Arc::new(Int64Array::from(vec![at_ms(DATE_1, 9, 0, 10)])),
                    Arc::new(StringArray::from(vec![None::<&str>])),
                    Arc::new(Int64Array::from(vec![None::<i64>])),
                    Arc::new(Int64Array::from(vec![None::<i64>])),
                    Arc::new(Int64Array::from(vec![None::<i64>])),
                    Arc::new(Int64Array::from(vec![None::<i64>])),
                ],
            )
            .unwrap(),
        ),
        (
            "0w",
            symbol_only_schema(),
            RecordBatch::try_new(symbol_only_schema(), vec![Arc::new(StringArray::from(vec![item.as_str()]))]).unwrap(),
        ),
        (
            "0F",
            Arc::new(Schema::new(vec![
                Field::new("symbol", DataType::Utf8, false),
                Field::new("recv_ms", DataType::Int64, true),
            ])),
            RecordBatch::try_new(
                Arc::new(Schema::new(vec![
                    Field::new("symbol", DataType::Utf8, false),
                    Field::new("recv_ms", DataType::Int64, true),
                ])),
                vec![
                    Arc::new(StringArray::from(vec![item.as_str()])),
                    Arc::new(Int64Array::from(vec![None::<i64>])),
                ],
            )
            .unwrap(),
        ),
        (
            "0F",
            symbol_only_schema(),
            RecordBatch::try_new(symbol_only_schema(), vec![Arc::new(StringArray::from(vec![item.as_str()]))]).unwrap(),
        ),
    ];

    for (index, (type_code, schema, batch)) in cases.into_iter().enumerate() {
        let dir = tempdir().unwrap();
        let data = dir.path().join("data");
        let shared = dir.path().join("shared");
        fs::create_dir_all(&data).unwrap();
        finalize_synthetic_day(&data, &shared, DATE_1, raw_buckets);

        let wrong_path = store_dir(&data, DATE_1).join(type_code).join(&wrong_file);
        write_parquet_batch(&wrong_path, schema, &batch);

        let err = write_micro_minutes(&data, &shared, DATE_1, 2, raw_buckets).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData, "case {index} ({type_code})");
    }
}
