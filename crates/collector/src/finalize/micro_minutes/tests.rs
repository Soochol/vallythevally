use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io;
use std::path::Path;
use std::process::ExitCode;
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;

use arrow_array::{Array, Int32Array, Int64Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema};
use domain::{KstDate, KstTime, StockCode, TimeOfDay};
use parquet::arrow::ArrowWriter;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::basic::{Compression, Encoding};
use parquet::file::reader::{FileReader, SerializedFileReader};
use serde_json::{Map, json};
use server::api::BrokerDaySource;
use server::collected::Collected;
use server::collected_store::CollectedStore;
use server::micro_series::{
    BrokerMinuteBucket, ProgramMinuteBucket, TickMinuteBucket, bucket_brokers_by_minute, bucket_program_by_minute, bucket_ticks_by_minute,
};
use server::shared_data::micro_minutes::{
    self, BrokerMinuteSummary, COL_BUY_VOLUME, COL_FOREIGN_EST_NET_QTY, COL_LARGE_NET_WON, COL_MID_NET_WON, COL_MINUTE,
    COL_PROGRAM_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_QTY, COL_PROGRAM_SELL_MILLION_WON, COL_RETAIL_NET_WON,
    COL_SELL_VOLUME, COL_SYMBOL, COL_TOP5_FOREIGN_NET_QTY, COL_TOTAL_TRADED_WON, COL_TRADES, COL_WHALE_NET_WON, DELTA_ENCODED_COLUMNS,
    METADATA_BUCKET, METADATA_BUCKETS, METADATA_FORMAT_VERSION, MicroMinuteRow, ProgramMinuteSummary, TickMinuteSummary,
};
use server::shared_data::{CollectorPaths, daily_micro_path};
use tempfile::tempdir;

use super::*;
use crate::calendar::Day;
use crate::finalize::complete::COMPLETE_FILE_NAME;
use crate::finalize::{Options, finalize_day_with_shared, write_store};
use crate::keys::KeyRole;
use crate::plan::{InputSummary, KeyShare, MARKET_TYPES, PlanFile, write_plan};
use crate::protocol::KeyName;
use crate::raw_write::{RawLine, RawWriter};

const DATE_1: u32 = 20_261_124;
const DATE_2: u32 = 20_261_125;
const DATE_3: u32 = 20_261_126;
const DATE_4: u32 = 20_261_127;
const FULL_STOCK: &str = "005930";
const TRADE_ONLY_STOCK: &str = "000660";
const SILENT_STOCK: &str = "035420";
const UNPLANNED_STOCK: &str = "051910";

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

fn broker_frame(item: &str, foreign_est: Option<i64>, sells: &[(&str, &str, i64)], buys: &[(&str, &str, i64)]) -> String {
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
    emit_synthetic_day_with_plan(data, date, true);
}

fn emit_synthetic_day_with_plan(data: &Path, date: u32, with_plan: bool) {
    if with_plan {
        write_day_plan(data, date, &[FULL_STOCK, TRADE_ONLY_STOCK, SILENT_STOCK]);
    }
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

    emit(at_ms(date, 9, 0, 7), trade_frame(&format!("{UNPLANNED_STOCK}_AL"), "090007", "+80000", "+500"));
    emit(at_ms(date, 9, 0, 8), program_frame(&format!("{UNPLANNED_STOCK}_AL"), "090008", 5, 15, 100, 10));
    emit(at_ms(date, 9, 0, 9), broker_frame(&format!("{UNPLANNED_STOCK}_AL"), Some(200), &[], &[("033", "JP모간", 100)]));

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
            let program = (!prog_net.is_null(row)).then(|| ProgramMinuteSummary {
                net_buy_qty: prog_qty.value(row),
                net_buy_million_won: prog_net.value(row),
                buy_million_won: prog_buy.value(row),
                sell_million_won: prog_sell.value(row),
            });
            let broker = (!top5_foreign.is_null(row)).then(|| BrokerMinuteSummary {
                foreign_est_net_qty: (!foreign_est.is_null(row)).then(|| foreign_est.value(row)),
                top5_foreign_net_qty: top5_foreign.value(row),
            });
            out.push(MicroMinuteRow {
                symbol: symbols.value(row).to_owned(),
                minute: minutes.value(row),
                tick: TickMinuteSummary {
                    trades: trades.value(row),
                    buy_volume: buy_vol.value(row),
                    sell_volume: sell_vol.value(row),
                    total_traded_won: total_won.value(row),
                    whale_net_won: whale.value(row),
                    large_net_won: large.value(row),
                    mid_net_won: mid.value(row),
                    retail_net_won: retail.value(row),
                },
                program,
                broker,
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
    let ticks = rows.iter().filter_map(|row| row.tick_bucket(day_start)).collect();
    let programs = rows.iter().filter_map(|row| row.program_bucket(day_start)).collect();
    let brokers = rows.iter().filter_map(|row| row.broker_bucket(day_start)).collect();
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

fn read_all_rows_in_day(day_dir: &Path) -> BTreeMap<String, Vec<MicroMinuteRow>> {
    let mut by_symbol: BTreeMap<String, Vec<MicroMinuteRow>> = BTreeMap::new();
    for entry in fs::read_dir(day_dir).unwrap() {
        let entry = entry.unwrap();
        for row in read_summary_file(&entry.path()) {
            by_symbol.entry(row.symbol.clone()).or_default().push(row);
        }
    }
    by_symbol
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

    let options = Options {
        data_dir: data.clone(),
        date: DATE_1,
        threads: 2,
        buckets: 8,
        verify_only: false,
        spill_budget_bytes: 1 << 20,
    };
    assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);

    let day_dir = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    assert!(day_dir.is_dir());
    assert!(read_all_rows_in_day(&day_dir).is_empty());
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
    let failure = write_micro_minutes_with_hook(&data, &shared, DATE_1, 1, 8, |_| Err(io::Error::other("injected write failure")));
    assert!(failure.is_err());
    assert_eq!(fs::read(&sentinel).unwrap(), b"old-version");
    assert!(!micro_minutes::day_dir(&shared, &format!(".{DATE_1}.tmp-{}", std::process::id())).exists());
}

#[test]
fn backfill_rejects_unverified_wrong_version_and_corrupt_complete_json() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let bad_cases = [
        (DATE_1, json!({"format_version": 1, "date": DATE_1, "verify": {"passed": false}, "stocks": []}).to_string()),
        (DATE_2, json!({"format_version": 2, "date": DATE_2, "verify": {"passed": true}, "stocks": []}).to_string()),
        (DATE_3, "{corrupt-json".to_owned()),
        (DATE_4, json!({"format_version": 1, "date": DATE_4, "verify": {"passed": true}}).to_string()),
    ];
    for (date, body) in &bad_cases {
        let store = store_dir(&data, *date);
        fs::create_dir_all(&store).unwrap();
        fs::write(store.join(COMPLETE_FILE_NAME), body).unwrap();
        assert!(write_micro_minutes(&data, &shared, *date, 1, 8).is_err());
    }

    let report = backfill_micro_minutes(&MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_4,
        threads: 2,
        buckets: 8,
        overwrite: false,
    })
    .unwrap();
    assert!(report.written.is_empty());
    assert!(report.skipped.is_empty());
    assert!(report.failed.is_empty());
    for (date, _) in bad_cases {
        assert!(!micro_minutes::day_dir(&shared, &date.to_string()).exists());
    }
}

#[test]
fn backfill_without_overwrite_recovers_interrupted_swap_and_skips_existing_day() {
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
    assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);

    let published = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let old_dir = micro_minutes::day_dir(&shared, &format!("{DATE_1}{REPLACED_SUFFIX}12345"));
    fs::rename(&published, &old_dir).unwrap();
    let marker = old_dir.join("preserved.marker");
    fs::write(&marker, b"from-before-crash").unwrap();

    let report = backfill_micro_minutes(&MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_1,
        threads: 2,
        buckets: 8,
        overwrite: false,
    })
    .unwrap();
    assert!(report.written.is_empty());
    assert_eq!(report.skipped, vec![DATE_1]);
    assert!(report.failed.is_empty());
    assert!(!old_dir.exists());
    assert_eq!(fs::read(published.join("preserved.marker")).unwrap(), b"from-before-crash");
}

#[test]
fn concurrent_writers_serialize_on_root_lock_and_use_pid_scoped_tmp_dir() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    emit_synthetic_day(&data, DATE_1);

    let options = Options {
        data_dir: data.clone(),
        date: DATE_1,
        threads: 1,
        buckets: 4,
        verify_only: false,
        spill_budget_bytes: 1 << 20,
    };
    assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);

    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let release_rx = Mutex::new(release_rx);
    let observed_tmp = Arc::new(Mutex::new(false));
    let observed_tmp_a = Arc::clone(&observed_tmp);
    let data_a = data.clone();
    let shared_a = shared.clone();

    let handle_a = thread::spawn(move || {
        let entered_tx = Mutex::new(Some(entered_tx));
        write_micro_minutes_with_hook(&data_a, &shared_a, DATE_1, 1, 4, |_| {
            if let Some(tx) = entered_tx.lock().unwrap().take() {
                let expected_tmp = micro_minutes::day_dir(&shared_a, &format!(".{DATE_1}.tmp-{}", std::process::id()));
                *observed_tmp_a.lock().unwrap() = expected_tmp.is_dir();
                tx.send(()).unwrap();
                release_rx.lock().unwrap().recv().unwrap();
            }
            Ok(())
        })
    });

    entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(*observed_tmp.lock().unwrap());

    let (done_b_tx, done_b_rx) = mpsc::channel();
    let data_b = data.clone();
    let shared_b = shared.clone();
    let handle_b = thread::spawn(move || {
        let res = write_micro_minutes(&data_b, &shared_b, DATE_1, 1, 4);
        let _ = done_b_tx.send(());
        res
    });

    assert!(done_b_rx.recv_timeout(Duration::from_millis(120)).is_err());
    release_tx.send(()).unwrap();

    handle_a.join().unwrap().unwrap();
    handle_b.join().unwrap().unwrap();
    assert!(!micro_minutes::day_dir(&shared, &format!(".{DATE_1}.tmp-{}", std::process::id())).exists());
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

#[derive(Clone, Default)]
struct CapturedWriter {
    buf: Arc<Mutex<Vec<u8>>>,
}

impl io::Write for CapturedWriter {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.lock().unwrap().extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[test]
fn finalize_day_with_shared_succeeds_and_warns_when_micro_minutes_write_fails() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&shared).unwrap();
    fs::write(micro_minutes::root_dir(&shared), b"not-a-directory").unwrap();
    emit_synthetic_day(&data, DATE_1);

    let captured = CapturedWriter::default();
    let writer_handle = captured.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::WARN)
        .with_ansi(false)
        .with_writer(move || writer_handle.clone())
        .finish();

    let options = Options {
        data_dir: data.clone(),
        date: DATE_1,
        threads: 2,
        buckets: 8,
        verify_only: false,
        spill_budget_bytes: 1 << 20,
    };
    let report = tracing::subscriber::with_default(subscriber, || finalize_day_with_shared(&options, &shared)).unwrap();
    assert!(report.passed);
    assert!(store_dir(&data, DATE_1).join(COMPLETE_FILE_NAME).is_file());
    assert!(daily_micro_path(&shared, DATE_1).is_file());

    let logged = String::from_utf8(captured.buf.lock().unwrap().clone()).unwrap();
    assert!(logged.contains("분 요약 파일을 쓰지 못했습니다"), "expected warn log, got: {logged}");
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
    assert!(bytes_per_stock < 64 * 1024);
}

#[test]
fn ignores_parquet_files_outside_verify_buckets_and_rejects_mixed_bucket_duplicates() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    emit_synthetic_day(&data, DATE_1);

    let raw_buckets = 4usize;
    let options = Options {
        data_dir: data.clone(),
        date: DATE_1,
        threads: 2,
        buckets: raw_buckets,
        verify_only: false,
        spill_budget_bytes: 1 << 20,
    };
    assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);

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
fn single_date_cli_fails_on_missing_unverified_or_corrupt_complete_json() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    let run_cli = |extra: &[&str]| {
        let mut argv = vec![
            "--micro-minutes".to_owned(),
            "--data".to_owned(),
            data.to_str().unwrap().to_owned(),
            "--shared".to_owned(),
            shared.to_str().unwrap().to_owned(),
        ];
        argv.extend(extra.iter().map(|token| (*token).to_owned()));
        crate::finalize::run(&argv)
    };

    assert_eq!(run_cli(&["--date", &DATE_1.to_string()]), ExitCode::FAILURE);

    let store_failed = store_dir(&data, DATE_2);
    fs::create_dir_all(&store_failed).unwrap();
    fs::write(
        store_failed.join(COMPLETE_FILE_NAME),
        json!({"format_version": 1, "date": DATE_2, "verify": {"passed": false, "buckets": 4}, "stocks": []}).to_string(),
    )
    .unwrap();
    assert_eq!(run_cli(&["--date", &DATE_2.to_string()]), ExitCode::FAILURE);

    let store_corrupt = store_dir(&data, DATE_3);
    fs::create_dir_all(&store_corrupt).unwrap();
    fs::write(store_corrupt.join(COMPLETE_FILE_NAME), "{corrupt").unwrap();
    assert_eq!(run_cli(&["--date", &DATE_3.to_string()]), ExitCode::FAILURE);

    assert_eq!(run_cli(&["--from", &DATE_1.to_string(), "--to", &DATE_3.to_string()]), ExitCode::SUCCESS);

    emit_synthetic_day(&data, DATE_4);
    let options = Options {
        data_dir: data.clone(),
        date: DATE_4,
        threads: 2,
        buckets: 4,
        verify_only: false,
        spill_budget_bytes: 1 << 20,
    };
    assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);
    let day_dir = micro_minutes::day_dir(&shared, &DATE_4.to_string());
    fs::remove_dir_all(&day_dir).unwrap();

    assert_eq!(run_cli(&["--date", &DATE_4.to_string(), "--buckets", "4"]), ExitCode::SUCCESS);
    assert!(day_dir.is_dir());

    let sentinel = day_dir.join("keep.marker");
    fs::write(&sentinel, b"stay").unwrap();
    assert_eq!(run_cli(&["--date", &DATE_4.to_string(), "--buckets", "4"]), ExitCode::SUCCESS);
    assert_eq!(fs::read(&sentinel).unwrap(), b"stay");

    assert_eq!(run_cli(&["--date", &DATE_4.to_string(), "--buckets", "4", "--overwrite"]), ExitCode::SUCCESS);
    assert!(!sentinel.exists());
}

#[test]
fn global_lock_cleans_stale_tmp_dirs_across_all_dates() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    emit_synthetic_day(&data, DATE_1);

    let options = Options {
        data_dir: data.clone(),
        date: DATE_1,
        threads: 2,
        buckets: 4,
        verify_only: false,
        spill_budget_bytes: 1 << 20,
    };
    assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);

    let root = micro_minutes::root_dir(&shared);
    let stale_other_1 = root.join(format!(".{DATE_2}.tmp-99999"));
    let stale_other_2 = root.join(format!(".{DATE_3}.tmp-88888"));
    let unrelated_dotfile = root.join(".keep");
    fs::create_dir_all(&stale_other_1).unwrap();
    fs::create_dir_all(&stale_other_2).unwrap();
    fs::write(&unrelated_dotfile, b"keep").unwrap();

    write_micro_minutes(&data, &shared, DATE_1, 2, 4).unwrap();
    assert!(!stale_other_1.exists());
    assert!(!stale_other_2.exists());
    assert!(unrelated_dotfile.is_file());

    let stale_on_skip = root.join(format!(".{DATE_4}.tmp-77777"));
    fs::create_dir_all(&stale_on_skip).unwrap();

    let report = backfill_micro_minutes(&MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_1,
        threads: 2,
        buckets: 4,
        overwrite: false,
    })
    .unwrap();
    assert_eq!(report.skipped, vec![DATE_1]);
    assert!(!stale_on_skip.exists());
    assert!(unrelated_dotfile.is_file());
}

#[cfg(unix)]
#[test]
fn overwrite_false_refuses_non_directory_and_swap_recovery_does_not_block_other_dates() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();

    for date in [DATE_1, DATE_2, DATE_3, DATE_4] {
        emit_synthetic_day(&data, date);
        let options = Options {
            data_dir: data.clone(),
            date,
            threads: 2,
            buckets: 4,
            verify_only: false,
            spill_budget_bytes: 1 << 20,
        };
        assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);
    }

    let root = micro_minutes::root_dir(&shared);
    let day_1 = micro_minutes::day_dir(&shared, &DATE_1.to_string());
    let day_2 = micro_minutes::day_dir(&shared, &DATE_2.to_string());
    let day_3 = micro_minutes::day_dir(&shared, &DATE_3.to_string());
    let day_4 = micro_minutes::day_dir(&shared, &DATE_4.to_string());

    fs::remove_dir_all(&day_1).unwrap();
    fs::write(&day_1, b"not-a-dir").unwrap();
    let day_1_old = root.join(format!("{DATE_1}{REPLACED_SUFFIX}100"));
    fs::create_dir_all(&day_1_old).unwrap();

    fs::remove_dir_all(&day_2).unwrap();
    let symlink_target = dir.path().join("external-dir");
    fs::create_dir_all(&symlink_target).unwrap();
    std::os::unix::fs::symlink(&symlink_target, &day_2).unwrap();

    fs::remove_dir_all(&day_3).unwrap();

    let day_4_old = root.join(format!("{DATE_4}{REPLACED_SUFFIX}200"));
    fs::rename(&day_4, &day_4_old).unwrap();
    fs::write(day_4_old.join("recovered.marker"), b"ok").unwrap();

    let report = backfill_micro_minutes(&MicroMinutesRangeOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        from: DATE_1,
        to: DATE_4,
        threads: 2,
        buckets: 4,
        overwrite: false,
    })
    .unwrap();

    assert_eq!(report.written.iter().map(|item| item.date).collect::<Vec<_>>(), vec![DATE_3]);
    assert_eq!(report.skipped, vec![DATE_4]);
    let failed_dates: Vec<u32> = report.failed.iter().map(|(date, _)| *date).collect();
    assert_eq!(failed_dates, vec![DATE_1, DATE_2]);

    assert_eq!(fs::read(&day_1).unwrap(), b"not-a-dir");
    assert!(day_1_old.is_dir());
    assert!(fs::symlink_metadata(&day_2).unwrap().file_type().is_symlink());
    assert!(day_3.is_dir());
    assert!(!day_4_old.exists());
    assert_eq!(fs::read(day_4.join("recovered.marker")).unwrap(), b"ok");

    let single_err = write_micro_minutes_day(&MicroMinutesDayOptions {
        data_dir: data.clone(),
        shared_dir: shared.clone(),
        date: DATE_1,
        threads: 2,
        buckets: 4,
        overwrite: false,
    })
    .unwrap_err();
    assert_eq!(single_err.kind(), io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&day_1).unwrap(), b"not-a-dir");
}

#[test]
fn scan_programs_and_brokers_pick_latest_by_recv_ms_on_unsorted_parquet() {
    let dir = tempdir().unwrap();
    let data = dir.path().join("data");
    let shared = dir.path().join("shared");
    fs::create_dir_all(&data).unwrap();
    emit_synthetic_day(&data, DATE_1);

    let raw_buckets = 4usize;
    let options = Options {
        data_dir: data.clone(),
        date: DATE_1,
        threads: 2,
        buckets: raw_buckets,
        verify_only: false,
        spill_budget_bytes: 1 << 20,
    };
    assert!(finalize_day_with_shared(&options, &shared).unwrap().passed);

    let item = format!("{FULL_STOCK}_AL");
    let bucket = crate::finalize::bucket_of(&item, raw_buckets);
    let bucket_name = format!("{bucket:03}.parquet");

    let program_schema = Arc::new(Schema::new(vec![
        Field::new("symbol", DataType::Utf8, false),
        Field::new("recv_ms", DataType::Int64, false),
        Field::new("f20", DataType::Utf8, true),
        Field::new("f204", DataType::Int64, true),
        Field::new("f208", DataType::Int64, true),
        Field::new("f210", DataType::Int64, true),
        Field::new("f212", DataType::Int64, true),
    ]));
    let program_batch = RecordBatch::try_new(
        program_schema.clone(),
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
    let program_path = store_dir(&data, DATE_1).join("0w").join(&bucket_name);
    let mut program_writer = ArrowWriter::try_new(File::create(&program_path).unwrap(), program_schema, None).unwrap();
    program_writer.write(&program_batch).unwrap();
    program_writer.close().unwrap();

    let broker_schema = Arc::new(Schema::new(vec![
        Field::new("symbol", DataType::Utf8, false),
        Field::new("recv_ms", DataType::Int64, false),
        Field::new("f267", DataType::Int64, true),
        Field::new("f141", DataType::Utf8, true),
        Field::new("f146", DataType::Utf8, true),
        Field::new("f161", DataType::Int64, true),
        Field::new("f151", DataType::Utf8, true),
        Field::new("f156", DataType::Utf8, true),
        Field::new("f171", DataType::Int64, true),
    ]));
    let broker_batch = RecordBatch::try_new(
        broker_schema.clone(),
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
    let broker_path = store_dir(&data, DATE_1).join("0F").join(&bucket_name);
    let mut broker_writer = ArrowWriter::try_new(File::create(&broker_path).unwrap(), broker_schema, None).unwrap();
    broker_writer.write(&broker_batch).unwrap();
    broker_writer.close().unwrap();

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
