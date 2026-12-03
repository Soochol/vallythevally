use std::path::Path;

use domain::{FreshWall, FreshWallChange, FreshWallConfig, KstDate, MicroSide};
use duckdb::Connection;
use server::clock::kst;
use serde_json::json;
use server::collected_store::CollectedStore;
use server::fresh_walls::{FRESH_WALL_FIDS, FRESH_WALL_TYPE_CODE, FreshWallPoint, change_to_flow_row, store_day_spans};
use server::shared_data::{FlowDescription, FlowWriter, flow_path};

use crate::micro_events::{Harness, write_complete_with_gaps};

const BUCKETS: u64 = 64;
const SYMBOL: &str = "005930_AL";
const BEST_ASK: i64 = 18_340;
const BEST_BID: i64 = 18_330;
const TICK: i64 = 10;

fn bucket_file(symbol: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in symbol.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{:03}.parquet", hash % BUCKETS)
}

fn day() -> KstDate {
    KstDate::parse_yyyymmdd("20261125").unwrap()
}

fn at_sec(offset: i64) -> i64 {
    kst(day(), 9, 30, 0).unix() * 1000 + offset * 1000
}

fn write_parquet(day_dir: &Path, type_code: &str, rows: &[String]) {
    let parquet = day_dir.join(type_code).join(bucket_file(SYMBOL));
    std::fs::create_dir_all(parquet.parent().unwrap()).unwrap();
    let connection = Connection::open_in_memory().unwrap();
    connection
        .execute_batch(&format!("SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)", rows.join(" UNION ALL "), parquet.display()))
        .unwrap();
}

fn book_sql(recv_ms: i64, asks: [i64; 10]) -> String {
    let mut columns = vec![format!("'{SYMBOL}' AS symbol"), format!("{recv_ms}::BIGINT AS recv_ms")];
    for (level, qty) in asks.iter().enumerate() {
        columns.push(format!("{}::BIGINT AS f{}", BEST_ASK + TICK * level as i64, 41 + level));
        columns.push(format!("{qty}::BIGINT AS f{}", 61 + level));
    }
    for level in 0..10 {
        columns.push(format!("{}::BIGINT AS f{}", BEST_BID - TICK * level as i64, 51 + level));
        columns.push(format!("500::BIGINT AS f{}", 71 + level));
    }
    format!("SELECT {}", columns.join(", "))
}

fn trade_sql(recv_ms: i64, price: i64, signed_qty: i64) -> String {
    format!("SELECT '{SYMBOL}' AS symbol, {recv_ms}::BIGINT AS recv_ms, {price}::BIGINT AS f10, {signed_qty}::BIGINT AS f15")
}

fn with_wall(wall: bool) -> [i64; 10] {
    let mut asks = [500; 10];
    if wall {
        asks[3] += 2_500;
        asks[4] += 2_500;
        asks[5] += 2_000;
    }
    asks
}

fn write_day(day_dir: &Path, wall_secs: std::ops::Range<i64>, until_sec: i64) {
    let books: Vec<String> = (0..until_sec).map(|sec| book_sql(at_sec(sec), with_wall(wall_secs.contains(&sec)))).collect();
    write_parquet(day_dir, "0D", &books);
    let trades: Vec<String> = (0..until_sec).step_by(10).map(|sec| trade_sql(at_sec(sec) - 500, BEST_ASK, 10)).collect();
    write_parquet(day_dir, "0B", &trades);
}

#[test]
fn a_wall_added_later_is_found_in_the_stored_day_and_ends_when_pulled() {
    let tmp = tempfile::tempdir().unwrap();
    let day_dir = tmp.path().join("store").join("20261125");
    write_day(&day_dir, 60..120, 150);

    let store = CollectedStore::new();
    let spans = store_day_spans(&store, &day_dir, day(), "005930", BUCKETS, &[], FreshWallConfig::default()).unwrap();

    assert_eq!(spans.len(), 1);
    let span = &spans[0];
    assert_eq!(span.wall.side, MicroSide::Ask);
    assert_eq!((span.wall.low_won, span.wall.high_won), (18_370, 18_390));
    assert_eq!(span.wall.peak_qty, 7_000);
    assert_eq!(span.wall.added_from_ms, at_sec(60));
    assert_eq!(span.wall.born_ms, at_sec(63));
    assert_eq!(span.wall.level_median_qty, 500);
    assert_eq!(span.ended_ms, Some(at_sec(120)));
    assert_eq!(span.points, vec![FreshWallPoint { recv_ms: at_sec(63), qty: 7_000 }, FreshWallPoint { recv_ms: at_sec(120), qty: 0 }]);
}

#[test]
fn the_window_setting_decides_what_counts_as_fresh() {
    let tmp = tempfile::tempdir().unwrap();
    let day_dir = tmp.path().join("store").join("20261125");
    write_day(&day_dir, 60..62, 150);
    let store = CollectedStore::new();
    let one_frame_then_gone = store_day_spans(&store, &day_dir, day(), "005930", BUCKETS, &[], FreshWallConfig::default()).unwrap();
    assert!(one_frame_then_gone.is_empty());

    let tmp = tempfile::tempdir().unwrap();
    let day_dir = tmp.path().join("store").join("20261125");
    write_day(&day_dir, 60..150, 150);
    let short_window = FreshWallConfig::default().with_window_ms(2_000);
    assert!(store_day_spans(&store, &day_dir, day(), "005930", BUCKETS, &[], short_window).unwrap().is_empty());
    assert_eq!(store_day_spans(&store, &day_dir, day(), "005930", BUCKETS, &[], FreshWallConfig::default()).unwrap().len(), 1);
}

#[test]
fn a_collection_gap_ends_live_walls_and_restarts_without_history() {
    let tmp = tempfile::tempdir().unwrap();
    let day_dir = tmp.path().join("store").join("20261125");
    write_day(&day_dir, 60..150, 150);

    let store = CollectedStore::new();
    let gap = (at_sec(100) + 200, at_sec(101) + 500);
    let spans = store_day_spans(&store, &day_dir, day(), "005930", BUCKETS, &[gap], FreshWallConfig::default()).unwrap();

    assert_eq!(spans.len(), 1);
    assert_eq!(spans[0].wall.born_ms, at_sec(63));
    assert_eq!(spans[0].ended_ms, Some(at_sec(101)));
}

#[test]
fn a_symbol_without_stored_books_has_no_walls() {
    let tmp = tempfile::tempdir().unwrap();
    let day_dir = tmp.path().join("store").join("20261125");
    let store = CollectedStore::new();
    let spans = store_day_spans(&store, &day_dir, day(), "005930", BUCKETS, &[], FreshWallConfig::default()).unwrap();
    assert!(spans.is_empty());
}

#[tokio::test]
async fn the_endpoint_reads_a_closed_day_from_the_store_with_the_requested_window() {
    let tmp = tempfile::tempdir().unwrap();
    let hoga = tmp.path().join("hoga");
    write_complete_with_gaps(&hoga, "20261125", json!([]));
    write_day(&hoga.join("store").join("20261125"), 60..120, 150);
    let now = kst(KstDate::parse_yyyymmdd("20261126").unwrap(), 10, 0, 0);
    let h = Harness::start(now, Some(hoga), None).await;

    let (status, body) = h.get("/api/symbols/005930/fresh-walls?date=20261125").await;
    assert_eq!(status, 200);
    assert_eq!(body["source"], "store");
    assert_eq!(body["windowMs"], 600_000);
    let walls = body["walls"].as_array().unwrap();
    assert_eq!(walls.len(), 1);
    assert_eq!(walls[0]["wall"]["side"], "ask");
    assert_eq!(walls[0]["wall"]["lowWon"], 18_370);
    assert_eq!(walls[0]["wall"]["highWon"], 18_390);
    assert_eq!(walls[0]["wall"]["peakQty"], 7_000);
    assert_eq!(walls[0]["endedMs"], at_sec(120));
    assert_eq!(walls[0]["points"].as_array().unwrap().len(), 2);

    let (status, body) = h.get("/api/symbols/005930/fresh-walls?date=20261125&window=1").await;
    assert_eq!(status, 200);
    assert_eq!(body["windowMs"], 60_000);
    assert_eq!(body["walls"].as_array().unwrap().len(), 1);

    assert_eq!(h.get("/api/symbols/005930/fresh-walls?date=20261125&window=0").await.0, 400);
    assert_eq!(h.get("/api/symbols/005930/fresh-walls?date=2026-11-25").await.0, 400);
    assert_eq!(h.get("/api/symbols/KOSPI/fresh-walls").await.0, 400);
}

#[tokio::test]
async fn the_endpoint_folds_todays_collector_flow_into_spans() {
    let tmp = tempfile::tempdir().unwrap();
    let shared = tmp.path().join("shared");
    let now = kst(day(), 10, 0, 0);
    let wall = |qty: u64| FreshWall {
        id: 4,
        side: MicroSide::Bid,
        low_won: 18_300,
        high_won: 18_310,
        born_ms: at_sec(5),
        added_from_ms: at_sec(1),
        added_to_ms: at_sec(1),
        qty,
        peak_qty: 6_000,
        level_median_qty: 500,
    };
    let path = flow_path(&shared, "20261125", FRESH_WALL_TYPE_CODE, "005930", "k1");
    let mut writer = FlowWriter::open(&path, FlowDescription::new(FRESH_WALL_TYPE_CODE, "005930", "20261125", "k1", &FRESH_WALL_FIDS)).unwrap();
    writer
        .append(&[
            change_to_flow_row(at_sec(5), FreshWallChange::Appeared(wall(6_000))),
            change_to_flow_row(at_sec(9), FreshWallChange::Changed(wall(4_000))),
        ])
        .unwrap();
    let h = Harness::start(now, None, Some(shared)).await;

    let (status, body) = h.get("/api/symbols/005930/fresh-walls?window=30").await;
    assert_eq!(status, 200);
    assert_eq!(body["date"], "20261125");
    assert_eq!(body["source"], "flow");
    assert_eq!(body["windowMs"], 600_000);
    let walls = body["walls"].as_array().unwrap();
    assert_eq!(walls.len(), 1);
    assert_eq!(walls[0]["wall"]["side"], "bid");
    assert_eq!(walls[0]["wall"]["qty"], 4_000);
    assert_eq!(walls[0]["endedMs"], serde_json::Value::Null);
    assert_eq!(walls[0]["points"], json!([{"recvMs": at_sec(5), "qty": 6_000}, {"recvMs": at_sec(9), "qty": 4_000}]));
}

#[tokio::test]
async fn the_endpoint_has_no_walls_without_collected_data() {
    let now = kst(day(), 10, 0, 0);
    let h = Harness::start(now, None, None).await;
    let (status, body) = h.get("/api/symbols/005930/fresh-walls").await;
    assert_eq!(status, 200);
    assert_eq!(body["source"], "none");
    assert_eq!(body["walls"], json!([]));
}
