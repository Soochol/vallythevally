use std::fs;
use std::path::Path;
use std::time::Duration;

use collector::protocol::KeyName;
use collector::shared::quotes::{FLUSH_EVERY, QuoteFeed, QuoteWorker, prune_old_quote_cell_live_dirs, spawn};
use serde_json::{Map, Value, json};
use server::shared_data::{
    CurrentQuoteCellEntry, QuoteCell, QuoteCellFeedLine, live_quote_cell_current_path, live_quote_cell_feed_path,
    live_quote_cell_root, read_live_quote_cell_current, read_live_quote_cell_feed, read_quote_day,
};
use tokio_tungstenite::tungstenite::Utf8Bytes;

const DAY: u32 = 20_261_123;
const NEXT_DAY: u32 = 20_261_124;
const DAY_START_MS: i64 = 1_795_359_600_000;
const NEXT_DAY_START_MS: i64 = DAY_START_MS + 86_400_000;
const CODE: &str = "005930";
const OTHER: &str = "000660";

type Level = (i64, i64, i64);

fn sec(hour: u32, minute: u32, second: u32) -> u32 {
    hour * 3600 + minute * 60 + second
}

fn ms(day_start: i64, hour: u32, minute: u32, second: u32) -> i64 {
    day_start + i64::from(sec(hour, minute, second)) * 1000
}

fn frame(code: &str, time: &str, asks: &[Level], bids: &[Level]) -> Utf8Bytes {
    let mut values = Map::new();
    values.insert("21".to_owned(), json!(time));
    for (price_fid, qty_fid, krx_fid, nxt_fid, levels, sign) in
        [(41usize, 61usize, 6044usize, 6066usize, asks, "+"), (51, 71, 6054, 6076, bids, "-")]
    {
        for (index, &(price, krx, nxt)) in levels.iter().enumerate() {
            values.insert((price_fid + index).to_string(), json!(format!("{sign}{price}")));
            values.insert((qty_fid + index).to_string(), json!((krx + nxt).to_string()));
            values.insert((krx_fid + index).to_string(), json!(krx.to_string()));
            values.insert((nxt_fid + index).to_string(), json!(nxt.to_string()));
        }
    }
    json!({"trnm": "REAL", "data": [{"type": "0D", "item": format!("{code}_AL"), "values": values}]})
        .to_string()
        .into()
}

fn key() -> KeyName {
    KeyName::parse("collect-01").unwrap()
}

fn started(shared: &Path, now_ms: i64) -> (QuoteFeed, QuoteWorker) {
    spawn(shared.to_owned(), key(), now_ms)
}

async fn wait_until(what: &str, mut condition: impl FnMut() -> bool) {
    for _ in 0..200 {
        if condition() {
            return;
        }
        tokio::time::advance(FLUSH_EVERY).await;
        for _ in 0..10 {
            tokio::task::yield_now().await;
            tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(2))).await.unwrap();
        }
    }
    panic!("기다린 상태가 되지 않았다: {what}");
}

fn wide_frame(code: &str, time: &str, asks: [Level; 4], bids: [Level; 4]) -> Utf8Bytes {
    frame(code, time, &asks, &bids)
}

#[tokio::test(start_paused = true)]
async fn live_quote_worker_emits_quote_cell_feed_current_zero_invalid_minutes_and_skips_after_1600() {
    let folder = tempfile::tempdir().unwrap();
    let shared = folder.path().join("shared");
    let (feed, worker) = started(&shared, ms(DAY_START_MS, 9, 0, 0));

    feed.offer(
        ms(DAY_START_MS, 9, 0, 5),
        &wide_frame(
            CODE,
            "090005",
            [(10_100, 100, 9_000), (10_200, 40, 0), (10_300, 10, 0), (10_400, 5, 0)],
            [(10_000, 30, 8_000), (9_900, 70, 0), (9_800, 10, 0), (9_700, 5, 0)],
        ),
    );
    feed.offer(
        ms(DAY_START_MS, 9, 0, 45),
        &wide_frame(
            CODE,
            "090045",
            [(10_100, 20, 0), (10_200, 180, 0), (10_300, 10, 0), (10_400, 5, 0)],
            [(10_000, 50, 0), (9_900, 40, 0), (9_800, 10, 0), (9_700, 5, 0)],
        ),
    );
    feed.offer(
        ms(DAY_START_MS, 9, 1, 10),
        &wide_frame(
            CODE,
            "090110",
            [(10_100, 50, 0), (10_200, 10, 0), (10_300, 5, 0), (10_400, 5, 0)],
            [(10_000, 20, 0), (9_900, 10, 0), (9_800, 5, 0), (9_700, 5, 0)],
        ),
    );
    feed.offer(
        ms(DAY_START_MS, 9, 1, 55),
        &frame(CODE, "090155", &[(10_100, 9_000, 0)], &[(10_000, 8_000, 0)]),
    );
    feed.offer(
        ms(DAY_START_MS, 9, 2, 12),
        &wide_frame(
            CODE,
            "090212",
            [(10_100, 0, 500), (10_200, 0, 400), (10_300, 0, 300), (10_400, 0, 200)],
            [(10_000, 0, 600), (9_900, 0, 300), (9_800, 0, 200), (9_700, 0, 100)],
        ),
    );
    feed.offer(
        ms(DAY_START_MS, 9, 3, 20),
        &wide_frame(
            CODE,
            "090320",
            [(10_300, 90, 7_000), (10_400, 30, 0), (10_500, 5, 0), (10_600, 5, 0)],
            [(10_200, 60, 6_000), (10_100, 20, 0), (10_000, 5, 0), (9_900, 5, 0)],
        ),
    );
    let date_text = DAY.to_string();
    let feed_path = live_quote_cell_feed_path(&shared, &date_text, "collect-01");
    let current_path = live_quote_cell_current_path(&shared, &date_text, "collect-01");
    wait_until("초기 피드와 진행 파일", || {
        read_live_quote_cell_feed(&feed_path).is_ok_and(|lines| lines.len() == 3)
            && read_live_quote_cell_current(&current_path)
                .ok()
                .flatten()
                .is_some_and(|current| current.cells.get(CODE).is_some_and(|entry| entry.m == 543))
    })
    .await;
    let expected_540 = QuoteCell {
        ask_price_won: 10_200,
        ask_qty: 180,
        bid_price_won: 9_900,
        bid_qty: 70,
        tot_ask: 215,
        tot_bid: 105,
    };
    let expected_543 = QuoteCell {
        ask_price_won: 10_300,
        ask_qty: 90,
        bid_price_won: 10_200,
        bid_qty: 60,
        tot_ask: 130,
        tot_bid: 90,
    };
    assert_eq!(
        read_live_quote_cell_feed(&feed_path).unwrap(),
        vec![
            QuoteCellFeedLine::new(CODE.to_owned(), 540, sec(9, 0, 45), expected_540),
            QuoteCellFeedLine::new(CODE.to_owned(), 541, sec(9, 1, 55), QuoteCell::EMPTY),
            QuoteCellFeedLine::new(CODE.to_owned(), 542, sec(9, 2, 12), QuoteCell::EMPTY),
        ]
    );
    assert_eq!(
        read_live_quote_cell_current(&current_path).unwrap().unwrap().cells.get(CODE).copied(),
        Some(CurrentQuoteCellEntry::new(543, sec(9, 3, 20), expected_543))
    );

    feed.offer(
        ms(DAY_START_MS, 16, 0, 5),
        &wide_frame(
            OTHER,
            "160005",
            [(50_100, 200, 0), (50_200, 100, 0), (50_300, 50, 0), (50_400, 25, 0)],
            [(50_000, 150, 0), (49_900, 50, 0), (49_800, 25, 0), (49_700, 10, 0)],
        ),
    );
    feed.offer(
        ms(DAY_START_MS, 16, 1, 15),
        &wide_frame(
            OTHER,
            "160115",
            [(50_100, 300, 0), (50_200, 100, 0), (50_300, 50, 0), (50_400, 25, 0)],
            [(50_000, 250, 0), (49_900, 50, 0), (49_800, 25, 0), (49_700, 10, 0)],
        ),
    );
    wait_until("16시 이후 분 스킵 및 543 마감", || {
        read_live_quote_cell_feed(&feed_path).is_ok_and(|lines| lines.len() == 4)
            && read_live_quote_cell_current(&current_path)
                .ok()
                .flatten()
                .is_some_and(|current| current.cells.is_empty())
    })
    .await;

    let lines = read_live_quote_cell_feed(&feed_path).unwrap();
    assert_eq!(
        lines,
        vec![
            QuoteCellFeedLine::new(CODE.to_owned(), 540, sec(9, 0, 45), expected_540),
            QuoteCellFeedLine::new(CODE.to_owned(), 541, sec(9, 1, 55), QuoteCell::EMPTY),
            QuoteCellFeedLine::new(CODE.to_owned(), 542, sec(9, 2, 12), QuoteCell::EMPTY),
            QuoteCellFeedLine::new(CODE.to_owned(), 543, sec(9, 3, 20), expected_543),
        ]
    );

    let raw_lines: Vec<Value> = fs::read_to_string(&feed_path)
        .unwrap()
        .lines()
        .skip(1)
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(
        raw_lines[0],
        json!({"s": CODE, "m": 540, "c": sec(9, 0, 45), "k": [10_200, 180, 9_900, 70, 215, 105]})
    );
    assert_eq!(
        raw_lines[1],
        json!({"s": CODE, "m": 541, "c": sec(9, 1, 55), "k": [0, 0, 0, 0, 0, 0]})
    );
    assert_eq!(
        raw_lines[2],
        json!({"s": CODE, "m": 542, "c": sec(9, 2, 12), "k": [0, 0, 0, 0, 0, 0]})
    );

    let other_minutes = read_quote_day(&shared, &date_text, OTHER).unwrap().unwrap();
    assert_eq!(other_minutes.minutes.iter().map(|minute| minute.minute).collect::<Vec<_>>(), vec![960, 961]);

    let current = read_live_quote_cell_current(&current_path).unwrap().unwrap();
    assert!(current.cells.is_empty());

    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn live_quote_worker_rolls_over_day_and_recovers_after_broken_folder() {
    let folder = tempfile::tempdir().unwrap();
    let shared = folder.path().join("shared");
    let (feed, worker) = started(&shared, ms(DAY_START_MS, 9, 0, 0));

    feed.offer(
        ms(DAY_START_MS, 9, 0, 10),
        &wide_frame(
            CODE,
            "090010",
            [(10_100, 110, 0), (10_200, 20, 0), (10_300, 5, 0), (10_400, 5, 0)],
            [(10_000, 90, 0), (9_900, 10, 0), (9_800, 5, 0), (9_700, 5, 0)],
        ),
    );
    let day1_current_path = live_quote_cell_current_path(&shared, &DAY.to_string(), "collect-01");
    wait_until("첫날 진행 파일", || {
        read_live_quote_cell_current(&day1_current_path)
            .ok()
            .flatten()
            .is_some_and(|current| current.cells.contains_key(CODE))
    })
    .await;

    feed.offer(
        ms(NEXT_DAY_START_MS, 9, 0, 15),
        &wide_frame(
            CODE,
            "090015",
            [(11_100, 210, 0), (11_200, 30, 0), (11_300, 5, 0), (11_400, 5, 0)],
            [(11_000, 190, 0), (10_900, 20, 0), (10_800, 5, 0), (10_700, 5, 0)],
        ),
    );
    let day2_current_path = live_quote_cell_current_path(&shared, &NEXT_DAY.to_string(), "collect-01");
    wait_until("둘째날 진행 파일", || {
        read_live_quote_cell_current(&day2_current_path)
            .ok()
            .flatten()
            .is_some_and(|current| current.cells.contains_key(CODE))
    })
    .await;

    let day1_feed = read_live_quote_cell_feed(&live_quote_cell_feed_path(&shared, &DAY.to_string(), "collect-01")).unwrap();
    assert_eq!(
        day1_feed,
        vec![QuoteCellFeedLine::new(
            CODE.to_owned(),
            540,
            sec(9, 0, 10),
            QuoteCell {
                ask_price_won: 10_100,
                ask_qty: 110,
                bid_price_won: 10_000,
                bid_qty: 90,
                tot_ask: 140,
                tot_bid: 110,
            },
        )]
    );

    let day2_current = read_live_quote_cell_current(&live_quote_cell_current_path(&shared, &NEXT_DAY.to_string(), "collect-01"))
        .unwrap()
        .unwrap();
    assert_eq!(
        day2_current.cells.get(CODE).copied(),
        Some(CurrentQuoteCellEntry::new(
            540,
            sec(9, 0, 15),
            QuoteCell {
                ask_price_won: 11_100,
                ask_qty: 210,
                bid_price_won: 11_000,
                bid_qty: 190,
                tot_ask: 250,
                tot_bid: 220,
            },
        ))
    );
    drop(feed);
    worker.finish().await;

    let broken_folder = tempfile::tempdir().unwrap();
    let broken_shared = broken_folder.path().join("shared");
    fs::write(&broken_shared, "폴더가 아니다").unwrap();
    let (feed, worker) = started(&broken_shared, ms(DAY_START_MS, 9, 0, 0));
    feed.offer(
        ms(DAY_START_MS, 9, 0, 5),
        &wide_frame(
            CODE,
            "090005",
            [(10_100, 50, 0), (10_200, 10, 0), (10_300, 5, 0), (10_400, 5, 0)],
            [(10_000, 40, 0), (9_900, 10, 0), (9_800, 5, 0), (9_700, 5, 0)],
        ),
    );
    feed.offer(
        ms(DAY_START_MS, 9, 1, 5),
        &wide_frame(
            CODE,
            "090105",
            [(10_100, 70, 0), (10_200, 20, 0), (10_300, 5, 0), (10_400, 5, 0)],
            [(10_000, 60, 0), (9_900, 20, 0), (9_800, 5, 0), (9_700, 5, 0)],
        ),
    );
    wait_until("깨진 폴더 오류 기록", || worker.stats().store_errors() >= 1).await;

    fs::remove_file(&broken_shared).unwrap();
    let recovered_feed_path = live_quote_cell_feed_path(&broken_shared, &DAY.to_string(), "collect-01");
    let recovered_current_path = live_quote_cell_current_path(&broken_shared, &DAY.to_string(), "collect-01");
    wait_until("복구 뒤 호가 셀 쓰기", || {
        read_live_quote_cell_feed(&recovered_feed_path).is_ok_and(|lines| lines.len() == 1)
            && read_live_quote_cell_current(&recovered_current_path)
                .ok()
                .flatten()
                .is_some_and(|current| current.cells.get(CODE).is_some_and(|entry| entry.m == 541))
    })
    .await;

    let recovered_feed = read_live_quote_cell_feed(&recovered_feed_path).unwrap();
    assert_eq!(recovered_feed.len(), 1);
    assert_eq!(recovered_feed[0].m, 540);
    let recovered_current = read_live_quote_cell_current(&recovered_current_path).unwrap().unwrap();
    assert_eq!(recovered_current.cells.get(CODE).map(|entry| entry.m), Some(541));
    drop(feed);
    worker.finish().await;
}

#[tokio::test(start_paused = true)]
async fn prune_old_quote_cell_live_dirs_keeps_seven_recent_dates_and_preserves_current_and_non_dates() {
    let folder = tempfile::tempdir().unwrap();
    let shared = folder.path().join("shared");
    let root = live_quote_cell_root(&shared);
    for day in 20261110..=20261118 {
        fs::create_dir_all(root.join(day.to_string())).unwrap();
    }
    fs::create_dir_all(root.join("notes")).unwrap();
    fs::create_dir_all(root.join("20261399")).unwrap();
    fs::write(root.join("20261101"), b"file").unwrap();

    let removed = prune_old_quote_cell_live_dirs(&shared, 20261119).unwrap();
    assert_eq!(removed, 3);

    let mut remaining: Vec<String> = fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    remaining.sort();
    assert_eq!(
        remaining,
        ["20261101", "20261113", "20261114", "20261115", "20261116", "20261117", "20261118", "20261399", "notes"]
    );

    fs::create_dir_all(root.join("20261105")).unwrap();
    fs::create_dir_all(root.join("20261119")).unwrap();
    let removed_with_old_current = prune_old_quote_cell_live_dirs(&shared, 20261105).unwrap();
    assert_eq!(removed_with_old_current, 0);
    assert!(root.join("20261105").is_dir());

    let (feed, worker) = started(&shared, ms(DAY_START_MS, 9, 0, 0));
    feed.offer(
        ms(DAY_START_MS, 9, 0, 5),
        &frame(CODE, "090005", &[(10_100, 10, 0), (10_200, 5, 0)], &[(10_000, 10, 0), (9_900, 5, 0)]),
    );
    let worker_day_dir = root.join(DAY.to_string());
    wait_until("워커 새 날짜 폴더 생성", || worker_day_dir.is_dir()).await;
    drop(feed);
    worker.finish().await;

    let mut after_worker: Vec<String> = fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    after_worker.sort();
    assert_eq!(
        after_worker,
        ["20261101", "20261114", "20261115", "20261116", "20261117", "20261118", "20261119", "20261123", "20261399", "notes"]
    );
}

struct TestClock(std::sync::atomic::AtomicI64);

impl TestClock {
    fn new(now_ms: i64) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self(std::sync::atomic::AtomicI64::new(now_ms)))
    }

    fn set(&self, now_ms: i64) {
        self.0.store(now_ms, std::sync::atomic::Ordering::SeqCst);
    }
}

impl collector::collect::session::WallClock for TestClock {
    fn now_ms(&self) -> i64 {
        self.0.load(std::sync::atomic::Ordering::SeqCst)
    }
}

#[tokio::test(start_paused = true)]
async fn sealed_minute_waits_for_all_stocks_and_advances_for_silent_key_via_wall_clock() {
    let folder = tempfile::tempdir().unwrap();
    let shared = folder.path().join("shared");
    let clock = TestClock::new(ms(DAY_START_MS, 10, 0, 10));
    let (feed1, worker1) = collector::shared::quotes::spawn_with_clock(
        shared.clone(),
        KeyName::parse("collect-01").unwrap(),
        clock.clone(),
    );
    let (feed2, worker2) = collector::shared::quotes::spawn_with_clock(
        shared.clone(),
        KeyName::parse("collect-02").unwrap(),
        clock.clone(),
    );

    feed1.offer(
        ms(DAY_START_MS, 10, 0, 10),
        &wide_frame(
            CODE,
            "100010",
            [(10_100, 100, 0), (10_200, 40, 0), (10_300, 10, 0), (10_400, 5, 0)],
            [(10_000, 30, 0), (9_900, 70, 0), (9_800, 10, 0), (9_700, 5, 0)],
        ),
    );
    feed1.offer(
        ms(DAY_START_MS, 10, 0, 20),
        &wide_frame(
            OTHER,
            "100020",
            [(50_100, 200, 0), (50_200, 50, 0), (50_300, 10, 0), (50_400, 5, 0)],
            [(50_000, 150, 0), (49_900, 40, 0), (49_800, 10, 0), (49_700, 5, 0)],
        ),
    );
    clock.set(ms(DAY_START_MS, 10, 1, 2));
    feed1.offer(
        ms(DAY_START_MS, 10, 1, 1),
        &wide_frame(
            CODE,
            "100101",
            [(10_100, 120, 0), (10_200, 40, 0), (10_300, 10, 0), (10_400, 5, 0)],
            [(10_000, 40, 0), (9_900, 70, 0), (9_800, 10, 0), (9_700, 5, 0)],
        ),
    );

    let date_text = DAY.to_string();
    let feed1_path = live_quote_cell_feed_path(&shared, &date_text, "collect-01");
    let cur1_path = live_quote_cell_current_path(&shared, &date_text, "collect-01");
    let cur2_path = live_quote_cell_current_path(&shared, &date_text, "collect-02");

    wait_until("10:01:02 부분 플러시 시 600 미봉인", || {
        read_live_quote_cell_feed(&feed1_path).is_ok_and(|lines| lines.len() == 1)
            && read_live_quote_cell_current(&cur1_path).ok().flatten().is_some_and(|c| c.sealed_minute == Some(599))
            && read_live_quote_cell_current(&cur2_path).ok().flatten().is_some_and(|c| c.sealed_minute == Some(599))
    })
    .await;

    let before_seal = read_live_quote_cell_current(&cur1_path).unwrap().unwrap();
    assert_eq!(before_seal.sealed_minute, Some(599));
    assert!(before_seal.cells.contains_key(OTHER));

    clock.set(ms(DAY_START_MS, 10, 1, 5));
    wait_until("10:01:05 모든 종목 마감 뒤 600 봉인 및 무음 키 600 봉인", || {
        read_live_quote_cell_feed(&feed1_path).is_ok_and(|lines| lines.len() == 2)
            && read_live_quote_cell_current(&cur1_path).ok().flatten().is_some_and(|c| c.sealed_minute == Some(600))
            && read_live_quote_cell_current(&cur2_path).ok().flatten().is_some_and(|c| c.sealed_minute == Some(600))
    })
    .await;

    let lines = read_live_quote_cell_feed(&feed1_path).unwrap();
    assert_eq!(lines.len(), 2);
    assert!(lines.iter().any(|l| l.s == CODE && l.m == 600));
    assert!(lines.iter().any(|l| l.s == OTHER && l.m == 600));
    let silent_cur = read_live_quote_cell_current(&cur2_path).unwrap().unwrap();
    assert!(silent_cur.cells.is_empty());
    assert_eq!(silent_cur.sealed_minute, Some(600));

    drop(feed1);
    drop(feed2);
    worker1.finish().await;
    worker2.finish().await;
}
