use std::path::Path;

use duckdb::Connection;
use serde_json::json;

use crate::market;
use crate::scene::Launch;
use crate::table::Read;

pub const COLLECTED_DAYS: usize = 120;
pub const VI_PER_DAY: usize = 4;
const HOGA_DIR: &str = "hoga";
const BUCKETS: u64 = 64;
const ROUTE: &str = "/api/backtest/vi";

pub fn build(dir: &Path) {
    let store = dir.join(HOGA_DIR).join("store");
    let connection = Connection::open_in_memory().unwrap();
    let bucket = format!("{:03}.parquet", fnv1a(market::CHART_CODE) % BUCKETS);
    for day in market::weekdays_through(market::last_day(), COLLECTED_DAYS) {
        let folder = store.join(day.yyyymmdd());
        std::fs::create_dir_all(folder.join("1h")).unwrap();
        let complete = json!({
            "format_version": 1,
            "verify": {"passed": true, "buckets": BUCKETS},
            "raw_files": {"collect-01/0900-000.jsonl.zst": 10},
            "stocks": [{"code": market::CHART_CODE, "key": "collect-01", "registered": true, "received": true, "gaps": [], "handoff": null}],
        });
        std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
        let rows: Vec<String> = (0..VI_PER_DAY).map(|event| vi_row(day, 10 + event)).collect();
        connection.execute_batch(&format!("COPY ({}) TO '{}' (FORMAT parquet)", rows.join(" UNION ALL "), folder.join("1h").join(&bucket).display())).unwrap();
    }
}

fn vi_row(day: domain::KstDate, hour: usize) -> String {
    let code = market::CHART_CODE;
    let received = market_time::kst(day, hour as u32, 2, 0).unix() * 1000;
    format!("SELECT '{code}' AS symbol, {received}::BIGINT AS recv_ms, '{code}' AS f9001, '1' AS f9068, '1' AS f9069, 77000::BIGINT AS f1221, '{hour:02}0000' AS f1223, '{hour:02}0200' AS f1224, '2' AS f1225, 70000::BIGINT AS f1236, 70500::BIGINT AS f1237, 2.86::DOUBLE AS f1238, (-1.5)::DOUBLE AS f1239, 3.1::DOUBLE AS f1489, 2::BIGINT AS f1490")
}

fn fnv1a(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3))
}

pub fn arm(seed: &Path, read: &Read, launch: &mut Launch) {
    if read.route == ROUTE {
        launch.overrides.push(("VALLY_HOGA_DATA_DIR", seed.join(HOGA_DIR).into_os_string()));
    }
}
