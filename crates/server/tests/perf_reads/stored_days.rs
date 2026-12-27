use std::path::Path;

use domain::KstDate;
use duckdb::Connection;
use serde_json::json;
use server::shared_data::{ClosedQuotes, closed_day_dir, fnv1a_bucket, write_closed_quotes};

use crate::live_day::quote_minute;
use crate::market;
use crate::replay_day::{self as replay, BASE_PRICE_WON, PRICE_STEP_WON};

pub const STORE_DAYS: usize = 60;
pub const BUCKETS: usize = 64;
pub const BUCKET_NEIGHBOR_ROWS: usize = 2_000;
pub const MARKET_PREMARKET_ROWS: usize = 120;
pub const MARKET_OPENING_TRADE_ROWS: usize = 100;
pub const CLOSED_QUOTE_DAYS: usize = 30;
pub const CLOSED_QUOTE_MINUTES: usize = 720;
const TYPES: [&str; 8] = ["0B", "0D", "0w", "0H", "0F", "0E", "0g", "1h"];
const PRE_AFTER_HOURS_ROWS: usize = 60;

pub fn build(dir: &Path) {
    let hoga = replay::hoga_dir(dir);
    let connection = Connection::open_in_memory().unwrap();
    let collected: Vec<String> = market::codes().into_iter().take(replay::COLLECTED_STOCKS).collect();
    let days = replay::past_days(STORE_DAYS);
    let latest = *days.last().unwrap();
    for &day in &days {
        let folder = hoga.join("store").join(day.yyyymmdd());
        write_types(&connection, &folder, day, &collected, day == latest);
        write_complete(&folder, &collected);
    }
    let shared = replay::shared_dir(dir);
    let code = market::CHART_CODE;
    for &day in &days[days.len() - CLOSED_QUOTE_DAYS..] {
        let date = day.yyyymmdd();
        let quotes = ClosedQuotes { minutes: (0..CLOSED_QUOTE_MINUTES).map(quote_minute).collect(), gaps: Vec::new() };
        write_closed_quotes(&closed_day_dir(&shared, &date), &date, code, &quotes).unwrap();
    }
}

fn write_complete(folder: &Path, collected: &[String]) {
    let stocks: Vec<_> = collected.iter().map(|code| json!({"code": code, "key": replay::KEY_NAME, "registered": true, "received": true, "gaps": [], "handoff": null})).collect();
    let complete = json!({
        "format_version": 1,
        "verify": {"passed": true, "buckets": BUCKETS},
        "raw_files": {(format!("{}/0900-000.jsonl.zst", replay::KEY_NAME)): 10, (format!("{}/2000-000.jsonl.zst", replay::KEY_NAME)): 10},
        "stocks": stocks,
    });
    std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
}

struct Target {
    symbol: String,
    bucket: usize,
    rows: usize,
}

fn targets(code: &str, suffix: &str, busy_rows: usize, collected: &[String], neighbor_rows: usize, whole_market_rows: usize) -> Vec<Target> {
    let busy = format!("{code}{suffix}");
    let busy_bucket = fnv1a_bucket(&busy, BUCKETS);
    let mut targets = vec![Target { symbol: busy.clone(), bucket: busy_bucket, rows: busy_rows }];
    for other in collected.iter().filter(|other| other.as_str() != code) {
        let symbol = format!("{other}{suffix}");
        let bucket = fnv1a_bucket(&symbol, BUCKETS);
        let rows = if bucket == busy_bucket { neighbor_rows.max(whole_market_rows) } else { whole_market_rows };
        if rows > 0 {
            targets.push(Target { symbol, bucket, rows });
        }
    }
    targets
}

fn write_types(connection: &Connection, folder: &Path, day: KstDate, collected: &[String], market_wide: bool) {
    let code = market::CHART_CODE;
    let midnight = replay::midnight_ms(day);
    let premarket_rows = if market_wide { MARKET_PREMARKET_ROWS } else { 0 };
    let opening_rows = if market_wide { MARKET_OPENING_TRADE_ROWS } else { 0 };
    for type_code in TYPES {
        let out = folder.join(type_code);
        std::fs::create_dir_all(&out).unwrap();
        match type_code {
            "0B" => {
                let day_targets = targets(code, "_AL", replay::TRADES_PER_DAY, collected, BUCKET_NEIGHBOR_ROWS, 0);
                load(connection, &day_targets, midnight, replay::DAY_OPEN_SEC, replay::DAY_SECONDS);
                if opening_rows > 0 {
                    append(connection, &targets(code, "_AL", opening_rows, collected, opening_rows, opening_rows), midnight, 9 * 3600, 600);
                }
                copy(connection, &out, &trade_columns());
            }
            "0D" => {
                load(connection, &targets(code, "_AL", replay::BOOKS_PER_DAY, collected, BUCKET_NEIGHBOR_ROWS, 0), midnight, replay::DAY_OPEN_SEC, replay::DAY_SECONDS);
                copy(connection, &out, &book_columns());
            }
            "0w" => {
                load(connection, &targets(code, "_AL", replay::PROGRAM_ROWS_PER_DAY, collected, BUCKET_NEIGHBOR_ROWS / 4, 0), midnight, 9 * 3600, 23_400);
                copy(connection, &out, &program_columns());
            }
            "0H" => {
                load(connection, &targets(code, "_AL", replay::EXPECTED_ROWS_PER_DAY, collected, premarket_rows, premarket_rows), midnight, 8 * 3600 + 1800, 1800);
                copy(connection, &out, &expected_columns());
            }
            "0F" => {
                load(connection, &targets(code, "_AL", replay::BROKER_ROWS_PER_DAY, collected, BUCKET_NEIGHBOR_ROWS / 10, 0), midnight, 9 * 3600, 23_400);
                copy(connection, &out, &broker_columns());
            }
            "0E" => {
                load(connection, &targets(code, "_AL", replay::AFTER_HOURS_ROWS, collected, 0, 0), midnight, 15 * 3600 + 1800, 1800);
                append(connection, &targets(code, "_AL", PRE_AFTER_HOURS_ROWS, collected, 0, 0), midnight, 8 * 3600 + 1800, 600);
                copy(connection, &out, "printf('%02d%02d%02d', s // 3600, s // 60 % 60, s % 60) AS f21, (10000 + i)::BIGINT AS f131, (20000 + i)::BIGINT AS f135");
            }
            "0g" => {
                load(connection, &targets(code, "_AL", 1, collected, 1, usize::from(market_wide)), midnight, 8 * 3600, 60);
                copy(connection, &out, &format!("{BASE_PRICE_WON}::BIGINT AS f307, '0' AS f592"));
            }
            _ => {
                load(connection, &targets(code, "", replay::VI_PER_DAY, &[], 0, 0), midnight, 10 * 3600, 4 * 3600);
                copy(connection, &out, &vi_columns());
            }
        }
    }
}

fn load(connection: &Connection, targets: &[Target], midnight: i64, start_sec: usize, length_sec: usize) {
    connection.execute_batch("CREATE OR REPLACE TABLE feed (symbol VARCHAR, bucket INTEGER, i BIGINT, s BIGINT, recv_ms BIGINT, price BIGINT)").unwrap();
    append(connection, targets, midnight, start_sec, length_sec);
}

fn append(connection: &Connection, targets: &[Target], midnight: i64, start_sec: usize, length_sec: usize) {
    connection.execute_batch("CREATE OR REPLACE TEMP TABLE targets (symbol VARCHAR, bucket INTEGER, rows BIGINT)").unwrap();
    let mut appender = connection.appender("targets").unwrap();
    for target in targets {
        appender.append_row(duckdb::params![target.symbol, target.bucket as i64, target.rows as i64]).unwrap();
    }
    appender.flush().unwrap();
    drop(appender);
    let most = targets.iter().map(|target| target.rows).max().unwrap();
    connection
        .execute_batch(&format!(
            "INSERT INTO feed SELECT symbol, bucket, i, s, {midnight} + s * 1000 + i % 1000, {BASE_PRICE_WON} + {PRICE_STEP_WON} * ((s // 600) % 20) - {PRICE_STEP_WON} * 10
             FROM (SELECT symbol, bucket, r.i AS i, {start_sec} + r.i * {length_sec} // rows AS s FROM targets JOIN range({most}) r(i) ON r.i < targets.rows)"
        ))
        .unwrap();
}

fn copy(connection: &Connection, out: &Path, columns: &str) {
    let buckets: Vec<i64> = connection.prepare("SELECT DISTINCT bucket FROM feed").unwrap().query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect();
    for bucket in buckets {
        let path = out.join(format!("{bucket:03}.parquet"));
        connection
            .execute_batch(&format!("COPY (SELECT symbol, recv_ms, {columns} FROM feed WHERE bucket = {bucket} ORDER BY symbol, recv_ms) TO '{}' (FORMAT parquet, COMPRESSION zstd)", path.display()))
            .unwrap();
    }
}

const CLOCK_TEXT: &str = "printf('%02d%02d%02d', s // 3600, s // 60 % 60, s % 60)";

fn trade_columns() -> String {
    format!("{CLOCK_TEXT} AS f20, price AS f10, CASE WHEN i % 500 = 0 THEN 2000 WHEN i % 2 = 0 THEN 1 + i % 400 ELSE -(1 + i % 300) END::BIGINT AS f15, i % 2 = 0 AS f15_plus, (price * (1 + i % 400) // 1000000)::BIGINT AS f1313, CASE WHEN i % 5 = 0 THEN 'NXT' ELSE 'KRX' END AS f9081, 500::BIGINT AS f11")
}

fn book_columns() -> String {
    let wall = replay::WALL_QTY;
    let levels: Vec<String> = (0..10)
        .flat_map(|level| {
            let ask_qty = if level == 4 { format!("CASE WHEN (i // 200) % 2 = 1 THEN {wall} ELSE 300 + i % 97 END") } else { format!("300 + (i * {} ) % 997", level + 3) };
            [
                format!("price + {PRICE_STEP_WON} * {} AS f{}", level + 1, 41 + level),
                format!("price - {PRICE_STEP_WON} * {level} AS f{}", 51 + level),
                format!("({ask_qty})::BIGINT AS f{}", 61 + level),
                format!("(300 + (i * {}) % 991)::BIGINT AS f{}", level + 5, 71 + level),
            ]
        })
        .collect();
    format!("{CLOCK_TEXT} AS f21, {}, (5000 + i % 1000)::BIGINT AS f121, (6000 + i % 1000)::BIGINT AS f125", levels.join(", "))
}

fn program_columns() -> String {
    format!("{CLOCK_TEXT} AS f20, price AS f10, i::BIGINT AS f202, (i * 7 // 100)::BIGINT AS f204, (i * 2)::BIGINT AS f206, (i * 14 // 100)::BIGINT AS f208, i::BIGINT AS f210, 1::BIGINT AS f211, (i * 7 // 100)::BIGINT AS f212, 1::BIGINT AS f213")
}

fn expected_columns() -> String {
    format!("{CLOCK_TEXT} AS f20, price + i % 7 * {PRICE_STEP_WON} AS f10, (price - {BASE_PRICE_WON})::BIGINT AS f11, ((price - {BASE_PRICE_WON}) * 100.0 / {BASE_PRICE_WON})::DOUBLE AS f12, (100 + i % 900)::BIGINT AS f15, (1000 + i * 13)::BIGINT AS f13, '2' AS f25")
}

fn broker_columns() -> String {
    const NAMES: [&str; 5] = ["모간서울", "골드만삭스", "미래에셋", "키움증권", "한국증권"];
    let mut columns = Vec::new();
    for side in 0..2 {
        for (rank, name) in NAMES.iter().enumerate() {
            columns.push(format!("'{name}' AS f{}", 141 + side * 10 + rank));
            columns.push(format!("'{:03}' AS f{}", side * 10 + rank + 1, 146 + side * 10 + rank));
            columns.push(format!("(i * {} + 100)::BIGINT AS f{}", rank + 2, 161 + side * 10 + rank));
            columns.push(format!("{}::BIGINT AS f{}", rank + 1, 166 + side * 10 + rank));
        }
    }
    format!("{}, (i % 5000)::BIGINT AS f267, 10::BIGINT AS f268", columns.join(", "))
}

fn vi_columns() -> String {
    let code = market::CHART_CODE;
    format!("'{code}' AS f9001, '1' AS f9068, '1' AS f9069, 77000::BIGINT AS f1221, {CLOCK_TEXT} AS f1223, printf('%02d%02d%02d', (s + 120) // 3600, (s + 120) // 60 % 60, (s + 120) % 60) AS f1224, '2' AS f1225, 70000::BIGINT AS f1236, 70500::BIGINT AS f1237, 2.86::DOUBLE AS f1238, (-1.5)::DOUBLE AS f1239, 3.1::DOUBLE AS f1489, 2::BIGINT AS f1490")
}
