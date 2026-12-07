mod cli_and_backfill;
mod contract;
mod recovery;
mod scan_and_buckets;

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::Path;
use std::sync::Arc;

use arrow_array::{Array, Int32Array, Int64Array, RecordBatch, StringArray};
use arrow_schema::Schema;
use domain::{KstDate, KstTime, TimeOfDay};
use parquet::arrow::ArrowWriter;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use serde_json::{Map, json};
use server::micro_series::{BrokerMinuteBucket, ProgramMinuteBucket, TickMinuteBucket};
use server::shared_data::micro_minutes::{
    BrokerMinuteSummary, COL_BUY_VOLUME, COL_FOREIGN_EST_NET_QTY, COL_LARGE_NET_WON, COL_MID_NET_WON, COL_MINUTE,
    COL_PROGRAM_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_MILLION_WON, COL_PROGRAM_NET_BUY_QTY, COL_PROGRAM_SELL_MILLION_WON,
    COL_RETAIL_NET_WON, COL_SELL_VOLUME, COL_SYMBOL, COL_TOP5_FOREIGN_NET_QTY, COL_TOTAL_TRADED_WON, COL_TRADES,
    COL_WHALE_NET_WON, MicroMinuteRow, ProgramMinuteSummary, TickMinuteSummary,
};

use crate::calendar::Day;
use crate::finalize::{Options, finalize_day_with_shared};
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

fn day_options(data: &Path, date: u32, buckets: usize) -> Options {
    Options {
        data_dir: data.to_path_buf(),
        date,
        threads: 2,
        buckets,
        verify_only: false,
        spill_budget_bytes: 1 << 20,
    }
}

fn finalize_synthetic_day(data: &Path, shared: &Path, date: u32, buckets: usize) {
    emit_synthetic_day(data, date);
    let options = day_options(data, date, buckets);
    assert!(finalize_day_with_shared(&options, shared).unwrap().passed);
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
            sector_codes: Vec::new(),
            market_types: MARKET_TYPES.to_vec(),
            rest_jobs: Vec::new(),
            load: 0,
        }],
        excluded: Vec::new(),
        excluded_sectors: Vec::new(),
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

fn write_parquet_batch(path: &Path, schema: Arc<Schema>, batch: &RecordBatch) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let mut writer = ArrowWriter::try_new(File::create(path).unwrap(), schema, None).unwrap();
    writer.write(batch).unwrap();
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
    let ticks = rows
        .iter()
        .filter(|row| row.tick.trades > 0)
        .map(|row| TickMinuteBucket {
            minute_unix: day_start + i64::from(row.minute) * 60,
            whale_won: i128::from(row.tick.whale_net_won),
            large_won: i128::from(row.tick.large_net_won),
            mid_won: i128::from(row.tick.mid_net_won),
            retail_won: i128::from(row.tick.retail_net_won),
            total_traded_won: row.tick.total_traded_won.max(0) as u128,
            tick_count: row.tick.trades.max(0) as u64,
            buy_vol: row.tick.buy_volume.max(0) as u64,
            sell_vol: row.tick.sell_volume.max(0) as u64,
        })
        .collect();
    let programs = rows
        .iter()
        .filter_map(|row| {
            row.program.map(|program| ProgramMinuteBucket {
                minute_unix: day_start + i64::from(row.minute) * 60,
                net_buy_amount_million_won: program.net_buy_million_won,
                net_buy_qty: program.net_buy_qty,
                buy_amount_million_won: program.buy_million_won.max(0) as u64,
                sell_amount_million_won: program.sell_million_won.max(0) as u64,
            })
        })
        .collect();
    let brokers = rows
        .iter()
        .filter_map(|row| {
            row.broker.map(|broker| BrokerMinuteBucket {
                minute_unix: day_start + i64::from(row.minute) * 60,
                foreign_est_net_qty: broker.foreign_est_net_qty,
                top5_foreign_net_qty: broker.top5_foreign_net_qty,
            })
        })
        .collect();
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
