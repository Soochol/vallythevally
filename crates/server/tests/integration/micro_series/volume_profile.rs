use serde_json::{Value, json};
use server::collected::kind::{CollectedKind, TradeTicks};

use super::{Harness, TODAY, at_sec, date_of, tick_flow_row, tick_sql, write_complete, write_parquet};

const FIRST_DAY: u8 = 1;
const LAST_DAY: u8 = 20;
const DAYS: i64 = (LAST_DAY - FIRST_DAY + 1) as i64;

fn write_day(h: &Harness, day: u8, morning_buy_qty: i64) {
    let date = date_of(day).yyyymmdd();
    write_complete(&h.data, &date);
    write_parquet(
        &h.data,
        &date,
        TradeTicks::TYPE_CODE,
        "005930_AL",
        &[
            tick_sql(at_sec(day, 9, 0, 0) * 1000, "090000", 70_000, morning_buy_qty),
            tick_sql(at_sec(day, 10, 0, 0) * 1000, "100000", 70_100, -3),
            tick_sql(at_sec(day, 15, 0, 0) * 1000, "150000", 70_400, 5),
        ],
    );
}

fn remove_raw_ticks(h: &Harness) {
    for day in FIRST_DAY..=LAST_DAY {
        std::fs::remove_dir_all(h.data.join("store").join(date_of(day).yyyymmdd()).join(TradeTicks::TYPE_CODE)).unwrap();
    }
}

fn traded(body: &Value) -> Vec<(u64, u64, u64)> {
    let number = |bin: &Value, name: &str| bin[name].as_u64().unwrap();
    body["bins"].as_array().unwrap().iter().filter(|bin| bin["totalVol"] != json!(0)).map(|bin| (number(bin, "price"), number(bin, "buyVol"), number(bin, "sellVol"))).collect()
}

async fn ready(h: &Harness, path: &str) -> Value {
    let (status, body) = h.get(path).await;
    assert_eq!((status, &body["state"]), (200, &json!("ready")), "{body}");
    body
}

#[tokio::test]
async fn closed_days_and_the_live_day_add_up_and_edges_cut_by_the_clock() {
    let h = Harness::start(true).await;
    for day in FIRST_DAY..=LAST_DAY {
        write_day(&h, day, 10);
    }
    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<TradeTicks>(TODAY, "collect-01", &[tick_flow_row(at_sec(24, 9, 0, 10) * 1000, "090010", 70_000, 100)]);
    let route = |from: i64, to: i64| format!("/api/symbols/005930/volume-profile?bins=120&from={from}&to={to}");

    let whole = ready(&h, &route(at_sec(FIRST_DAY, 0, 0, 0), at_sec(24, 23, 59, 59))).await;
    assert_eq!(traded(&whole), vec![(70_000, 10 * DAYS as u64 + 100, 0), (70_100, 0, 3 * DAYS as u64), (70_400, 5 * DAYS as u64, 0)]);

    let cut = ready(&h, &route(at_sec(FIRST_DAY, 9, 0, 1), at_sec(LAST_DAY, 14, 59, 59))).await;
    assert_eq!(traded(&cut), vec![(70_000, 10 * (DAYS as u64 - 1), 0), (70_100, 0, 3 * DAYS as u64), (70_400, 5 * (DAYS as u64 - 1), 0)]);
}

#[tokio::test]
async fn repeated_reads_of_many_closed_days_do_not_open_the_raw_ticks_again() {
    let h = Harness::start(true).await;
    for day in FIRST_DAY..=LAST_DAY {
        write_day(&h, day, 10);
    }
    let range = format!("from={}&to={}", at_sec(FIRST_DAY, 0, 0, 0), at_sec(LAST_DAY, 23, 59, 59));
    let paths = ["volume-profile?", "tick-cvd?period=60m&", "tape-velocity?period=60m&"].map(|route| format!("/api/symbols/005930/{route}{range}"));
    let mut before = Vec::new();
    for path in &paths {
        before.push(ready(&h, path).await);
    }
    remove_raw_ticks(&h);
    for (path, before) in paths.iter().zip(&before) {
        assert_eq!(&ready(&h, path).await, before, "{path}");
    }
}

#[tokio::test]
async fn a_rewritten_closed_day_is_read_again() {
    let h = Harness::start(true).await;
    write_day(&h, LAST_DAY, 10);
    let path = format!("/api/symbols/005930/volume-profile?bins=120&from={}&to={}", at_sec(LAST_DAY, 0, 0, 0), at_sec(LAST_DAY, 23, 59, 59));
    assert_eq!(traded(&ready(&h, &path).await)[0], (70_000, 10, 0));
    std::fs::remove_file(h.data.join("store").join(date_of(LAST_DAY).yyyymmdd()).join("complete.json")).unwrap();
    write_day(&h, LAST_DAY, 25);
    assert_eq!(traded(&ready(&h, &path).await)[0], (70_000, 25, 0));
}
