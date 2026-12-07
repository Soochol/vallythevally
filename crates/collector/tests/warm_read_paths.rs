use std::fs;
use std::path::Path;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::Request;
use collector::calendar::Day;
use collector::finalize::{DEFAULT_SPILL_BUDGET_BYTES, Options, finalize_day, store_dir};
use collector::keys::KeyRole;
use collector::plan::{InputSummary, KeyShare, MARKET_TYPES, PlanFile, write_plan};
use collector::protocol::KeyName;
use collector::raw_write::{RawLine, RawWriter};
use collector::warm::move_sealed_days;
use http_body_util::BodyExt;
use serde_json::{Map, Value, json};
use server::clock::{Clock, kst};
use server::collected_store::warm::WARM_ROOT_MARK_FILE_NAME;
use shared_reads::{Reads, ReadsConfig};
use tempfile::tempdir;
use tower::ServiceExt;

const MOVED: u32 = 20_261_116;
const KEPT: u32 = 20_261_117;
const SYMBOL: &str = "005930_AL";

fn frame(type_code: &str, values: Map<String, Value>) -> String {
    json!({"trnm": "REAL", "data": [{"type": type_code, "item": SYMBOL, "values": values}]}).to_string()
}

fn text_values(pairs: &[(u32, String)]) -> Map<String, Value> {
    pairs.iter().map(|(fid, value)| (fid.to_string(), Value::String(value.clone()))).collect()
}

fn book(time: &str, wall: bool) -> String {
    let mut pairs = vec![(21, time.to_owned())];
    for level in 0..10u32 {
        let extra = if wall && (3..6).contains(&level) { 2_500 } else { 0 };
        pairs.push((41 + level, format!("+{}", 18_340 + 10 * level)));
        pairs.push((61 + level, (500 + extra).to_string()));
        pairs.push((51 + level, format!("+{}", 18_330 - 10 * level)));
        pairs.push((71 + level, "500".to_owned()));
    }
    frame("0D", text_values(&pairs))
}

fn write_day(data: &Path, date: u32) {
    let key = KeyName::parse("k1").unwrap();
    let plan = PlanFile {
        format_version: 1,
        date,
        created_at: "2026-11-16T07:00:00+09:00".to_owned(),
        input: InputSummary { active_keys: 1, universe_replaced: None },
        keys: vec![KeyShare {
            name: key.clone(),
            role: KeyRole::Collecting,
            app_key_hash: "hash-k1".to_owned(),
            stocks: vec!["005930".to_owned()],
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
    let day = Day::from_yyyymmdd(date).unwrap();
    let mut writer = RawWriter::for_key(data, key);
    let mut write = |recv_ms: i64, text: &str| writer.write(&RawLine::Frame { recv_ms, text }).unwrap();
    for second in 0..60i64 {
        let recv_ms = day.unix_ms_at_kst(8, 50) + second * 1000;
        let time = format!("0850{second:02}");
        write(recv_ms, &frame("0H", text_values(&[(20, time), (10, "+18400".to_owned()), (11, "+100".to_owned()), (12, "+0.55".to_owned()), (15, "1000".to_owned()), (13, "1000".to_owned())])));
    }
    for second in 0..150i64 {
        let recv_ms = day.unix_ms_at_kst(9, 30) + second * 1000;
        let time = format!("093{}{:02}", second / 60, second % 60);
        write(recv_ms, &book(&time, (60..120).contains(&second)));
        write(recv_ms + 100, &frame("0B", text_values(&[(20, time.clone()), (10, "+18340".to_owned()), (15, if (140..145).contains(&second) { "+3000" } else { "+10" }.to_owned()), (13, "100000".to_owned()), (228, "120.00".to_owned()), (9081, "KRX".to_owned())])));
        write(recv_ms + 200, &frame("0w", text_values(&[(20, time), (10, "+18340".to_owned()), (210, (second * 10).to_string()), (212, second.to_string()), (202, "1".to_owned()), (206, "2".to_owned())])));
    }
    write(day.unix_ms_at_kst(9, 33), &frame("0F", text_values(&[(141, "한국".to_owned()), (161, "100".to_owned()), (146, "001".to_owned()), (151, "서울".to_owned()), (171, "200".to_owned()), (156, "002".to_owned())])));
    writer.close().unwrap();
    let options = Options { data_dir: data.to_path_buf(), date, threads: 2, buckets: 4, verify_only: false, spill_budget_bytes: DEFAULT_SPILL_BUDGET_BYTES };
    assert!(finalize_day(&options).unwrap().passed);
}

fn router(data: &Path, shared: &Path) -> Router {
    let config = ReadsConfig {
        shared_dir: shared.to_path_buf(),
        poll: Duration::from_secs(60),
        financial_db: None,
        screener_db: None,
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: Some(data.to_path_buf()),
        archive_dir: None,
        query: None,
        latest_reuse: Duration::from_secs(3),
    };
    Reads::new(&config, Clock::fake(kst(domain::KstDate::new(2026, 11, 18).unwrap(), 10, 0, 0))).unwrap().router(None)
}

async fn get(router: &Router, path: &str) -> (u16, Value) {
    let response = router.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
    let status = response.status().as_u16();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let mut body: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(format!("{} bytes", bytes.len())));
    if let Some(object) = body.as_object_mut() {
        object.remove("cursor");
    }
    (status, body)
}

#[tokio::test]
async fn a_day_that_only_the_warm_root_holds_answers_like_before_the_move() {
    let data = tempdir().unwrap();
    let archive = tempdir().unwrap();
    fs::write(archive.path().join(WARM_ROOT_MARK_FILE_NAME), "").unwrap();
    write_day(data.path(), MOVED);
    write_day(data.path(), KEPT);
    let shared = data.path().join("shared");

    let reads = [
        ("/api/symbols/005930/book-replay/days".to_owned(), Some("/days")),
        (format!("/api/symbols/005930/book-replay/meta?date={MOVED}"), Some("/minutes")),
        (format!("/api/symbols/005930/book-replay?date={MOVED}"), Some("/books")),
        (format!("/api/symbols/005930/book-replay/span?date={MOVED}&startMinute=570"), None),
        (format!("/api/symbols/005930/fresh-walls?date={MOVED}"), Some("/walls")),
        (format!("/api/symbols/005930/micro-events?date={MOVED}"), Some("/events")),
        (format!("/api/premarket/snapshot?date={MOVED}"), Some("/rows")),
        (format!("/api/symbols/005930/program-series?date={MOVED}&period=1m"), Some("/points")),
        (format!("/api/symbols/005930/tick-cvd?date={MOVED}&period=1m"), Some("/points")),
        (format!("/api/symbols/005930/brokers?date={MOVED}"), Some("/snapshots")),
    ];
    let local = router(data.path(), &shared);
    let mut before = Vec::new();
    for (path, rows) in &reads {
        let (status, body) = get(&local, path).await;
        assert_eq!(status, 200, "{path}: {body}");
        if let Some(rows) = rows {
            assert!(body.pointer(rows).and_then(Value::as_array).is_some_and(|rows| !rows.is_empty()), "{path}: {body}");
        }
        before.push((status, body));
    }

    let report = move_sealed_days(data.path(), archive.path(), 1).unwrap();
    assert_eq!((report.moved, report.failed), (vec![MOVED], Vec::new()));
    assert!(!store_dir(data.path(), MOVED).exists());

    let warmed = router(data.path(), &shared);
    for ((path, _), earlier) in reads.iter().zip(&before) {
        assert_eq!(&get(&warmed, path).await, earlier, "{path}");
        assert_eq!(&get(&local, path).await, earlier, "{path}");
    }
}
