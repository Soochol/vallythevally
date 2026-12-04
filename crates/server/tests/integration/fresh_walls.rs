use std::path::Path;

use domain::{FreshWall, FreshWallChange, FreshWallConfig, KstDate, MicroSide};
use duckdb::Connection;
use server::clock::kst;
use serde_json::json;
use server::collected_store::CollectedStore;
use server::fresh_walls::{FRESH_WALL_FIDS, FRESH_WALL_TYPE_CODE, FreshWallPoint, change_to_flow_row, store_day_spans};
use server::shared_data::{CollectorPaths, FlowDescription, FlowWriter, flow_path};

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

fn hhmmss_mmm_for_offset(offset: i64) -> i64 {
    let total_sec = 9 * 3600 + 30 * 60 + offset;
    let h = total_sec / 3600;
    let m = (total_sec % 3600) / 60;
    let s = total_sec % 60;
    h * 10_000_000 + m * 100_000 + s * 1_000
}

fn archive_book_sql(ts_ms: i64, seq: i64, asks: [i64; 10]) -> String {
    let mut cols = vec![format!("{ts_ms}::BIGINT AS ts_ms"), format!("{seq}::INTEGER AS seq")];
    for (level, qty) in asks.iter().enumerate() {
        cols.push(format!("{}::INTEGER AS ask_p{}", BEST_ASK + TICK * level as i64, level + 1));
        cols.push(format!("{qty}::BIGINT AS ask_q{}", level + 1));
    }
    for level in 0..10 {
        cols.push(format!("{}::INTEGER AS bid_p{}", BEST_BID - TICK * level as i64, level + 1));
        cols.push(format!("500::BIGINT AS bid_q{}", level + 1));
    }
    let tot_ask: i64 = asks.iter().sum();
    cols.push(format!("{tot_ask}::BIGINT AS tot_ask"));
    cols.push("5000::BIGINT AS tot_bid".to_owned());
    format!("SELECT {}", cols.join(", "))
}

fn archive_trade_sql(ts_ms: i64, seq: i64, price: i64, qty: i64, side: i64) -> String {
    format!("SELECT {ts_ms}::BIGINT AS ts_ms, {seq}::INTEGER AS seq, {price}::INTEGER AS price, {qty}::INTEGER AS qty, {side}::TINYINT AS side")
}

fn write_archive_day(archive_root: &Path, date_str: &str, code: &str, wall_secs: std::ops::Range<i64>, until_sec: i64) {
    let hp = archive_root.join(date_str).join(code).join("hogaplay");
    std::fs::create_dir_all(&hp).unwrap();
    let conn = Connection::open_in_memory().unwrap();
    let books: Vec<String> = (0..until_sec)
        .map(|sec| archive_book_sql(hhmmss_mmm_for_offset(sec), sec + 1, with_wall(wall_secs.contains(&sec))))
        .collect();
    conn.execute_batch(&format!(
        "SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)",
        books.join(" UNION ALL "),
        hp.join("snapshots.parquet").display()
    ))
    .unwrap();
    let trades: Vec<String> = (10..until_sec)
        .step_by(10)
        .map(|sec| archive_trade_sql(hhmmss_mmm_for_offset(sec) - 500, sec, BEST_ASK, 10, 1))
        .collect();
    conn.execute_batch(&format!(
        "SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)",
        trades.join(" UNION ALL "),
        hp.join("trades.parquet").display()
    ))
    .unwrap();
}

#[tokio::test]
async fn the_endpoint_replays_a_past_day_from_hoga_archive_when_store_is_absent() {
    let tmp = tempfile::tempdir().unwrap();
    let archive = tmp.path().join("archive");
    write_archive_day(&archive, "20261125", "005930", 60..120, 150);
    let brokers_only = archive.join("20261125").join("000660").join("hogaplay");
    std::fs::create_dir_all(&brokers_only).unwrap();
    std::fs::write(brokers_only.join("brokers.parquet"), b"stub").unwrap();

    let now = kst(KstDate::parse_yyyymmdd("20261201").unwrap(), 10, 0, 0);
    let h = Harness::start_with_paths(now, CollectorPaths::archive_only(archive)).await;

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

    let (status, cached) = h.get("/api/symbols/005930/fresh-walls?date=20261125").await;
    assert_eq!(status, 200);
    assert_eq!(cached, body);

    let (status, short) = h.get("/api/symbols/005930/fresh-walls?date=20261125&window=1").await;
    assert_eq!(status, 200);
    assert_eq!(short["windowMs"], 60_000);
    assert_eq!(short["walls"].as_array().unwrap().len(), 1);

    let (status, missing_snaps) = h.get("/api/symbols/000660/fresh-walls?date=20261125").await;
    assert_eq!(status, 200);
    assert_eq!(missing_snaps["source"], "none");
    assert_eq!(missing_snaps["walls"], json!([]));
}

#[tokio::test]
async fn the_endpoint_falls_back_to_unfinalized_past_day_shared_flow() {
    let tmp = tempfile::tempdir().unwrap();
    let shared = tmp.path().join("shared");
    let wall = FreshWall {
        id: 8,
        side: MicroSide::Bid,
        low_won: 18_300,
        high_won: 18_310,
        born_ms: at_sec(15),
        added_from_ms: at_sec(10),
        added_to_ms: at_sec(12),
        qty: 6_500,
        peak_qty: 6_500,
        level_median_qty: 500,
    };
    let path = flow_path(&shared, "20261125", FRESH_WALL_TYPE_CODE, "005930", "k1");
    let mut writer = FlowWriter::open(&path, FlowDescription::new(FRESH_WALL_TYPE_CODE, "005930", "20261125", "k1", &FRESH_WALL_FIDS)).unwrap();
    writer.append(&[change_to_flow_row(at_sec(15), FreshWallChange::Appeared(wall))]).unwrap();

    let now = kst(KstDate::parse_yyyymmdd("20261126").unwrap(), 10, 0, 0);
    let h = Harness::start(now, None, Some(shared)).await;

    let (status, body) = h.get("/api/symbols/005930/fresh-walls?date=20261125&window=20").await;
    assert_eq!(status, 200);
    assert_eq!(body["source"], "flow");
    assert_eq!(body["windowMs"], 600_000);
    assert_eq!(body["walls"].as_array().unwrap().len(), 1);
    assert_eq!(body["walls"][0]["wall"]["peakQty"], 6_500);

    let (status, future) = h.get("/api/symbols/005930/fresh-walls?date=20261127").await;
    assert_eq!(status, 200);
    assert_eq!(future["source"], "none");
}

#[tokio::test]
async fn archive_window_changes_reuse_cached_stream_without_reloading_parquet() {
    let tmp = tempfile::tempdir().unwrap();
    let archive = tmp.path().join("archive");
    write_archive_day(&archive, "20261125", "005930", 60..120, 150);

    let now = kst(KstDate::parse_yyyymmdd("20261201").unwrap(), 10, 0, 0);
    let h = Harness::start_with_paths(now, CollectorPaths::archive_only(archive)).await;

    let (status, w10) = h.get("/api/symbols/005930/fresh-walls?date=20261125&window=10").await;
    assert_eq!(status, 200);
    assert_eq!(w10["windowMs"], 600_000);
    assert_eq!(w10["walls"].as_array().unwrap().len(), 1);
    assert_eq!(h.state.fresh_walls.archive_parquet_reads(), 1);

    let (status, w1) = h.get("/api/symbols/005930/fresh-walls?date=20261125&window=1").await;
    assert_eq!(status, 200);
    assert_eq!(w1["windowMs"], 60_000);
    assert_eq!(w1["walls"].as_array().unwrap().len(), 1);
    assert_eq!(h.state.fresh_walls.archive_parquet_reads(), 1);

    let (status, w30) = h.get("/api/symbols/005930/fresh-walls?date=20261125&window=30").await;
    assert_eq!(status, 200);
    assert_eq!(w30["windowMs"], 1_800_000);
    assert_eq!(w30["walls"].as_array().unwrap().len(), 1);
    assert_eq!(h.state.fresh_walls.archive_parquet_reads(), 1);
}

#[tokio::test]
async fn archive_fresh_walls_cache_invalidates_when_only_trades_parquet_updates() {
    let tmp = tempfile::tempdir().unwrap();
    let archive = tmp.path().join("archive");
    write_archive_day(&archive, "20261125", "005930", 60..120, 150);

    let now = kst(KstDate::parse_yyyymmdd("20261201").unwrap(), 10, 0, 0);
    let h = Harness::start_with_paths(now, CollectorPaths::archive_only(archive.clone())).await;

    let (status, _) = h.get("/api/symbols/005930/fresh-walls?date=20261125&window=10").await;
    assert_eq!(status, 200);
    assert_eq!(h.state.fresh_walls.archive_parquet_reads(), 1);

    let hp = archive.join("20261125").join("005930").join("hogaplay");
    let conn = Connection::open_in_memory().unwrap();
    let updated_trades: Vec<String> = (5..150)
        .step_by(5)
        .map(|sec| archive_trade_sql(hhmmss_mmm_for_offset(sec) - 500, sec, BEST_ASK, 25, 1))
        .collect();
    let next_trades = hp.join("trades.parquet.next");
    conn.execute_batch(&format!(
        "SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)",
        updated_trades.join(" UNION ALL "),
        next_trades.display()
    ))
    .unwrap();
    std::fs::rename(&next_trades, hp.join("trades.parquet")).unwrap();

    let (status, _) = h.get("/api/symbols/005930/fresh-walls?date=20261125&window=10").await;
    assert_eq!(status, 200);
    assert_eq!(h.state.fresh_walls.archive_parquet_reads(), 2);
}
