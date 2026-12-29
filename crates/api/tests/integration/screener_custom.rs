use crate::common;

use std::num::NonZeroU64;
use std::time::Duration;

use common::{Browser, Harness, Options, answer};
use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Volume};
use reqwest::Method;
use serde_json::{Value, json};
use server::api::Market;
use server::kiwoom::wire::{MillionWon, ScreenerListing};
use server::screener::store::{DayBar, Write};
use shared_data::{DataKind, Header, SnapshotBody, SnapshotRow, write_snapshot};
use shared_reads::{Reads, ReadsConfig};

const DAY: &str = "20261109";
const STORED: [&str; 3] = ["20261104", "20261105", "20261106"];
const MISSING: &str = "조건식 시험의 1번째 조건: 내 지표를 찾을 수 없습니다. 지운 지표라면 되살리거나 이 조건을 빼세요";

struct Front {
    harness: Harness,
    _shared: tempfile::TempDir,
}

async fn front() -> Front {
    let shared = tempfile::Builder::new().prefix("api-screener-custom").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let today = KstDate::parse_yyyymmdd(DAY).unwrap();
    let now = KstTime::from_kst_civil(today, TimeOfDay::hms(10, 0, 0).unwrap());
    let days: Vec<KstDate> = STORED.iter().map(|day| KstDate::parse_yyyymmdd(day).unwrap()).collect();
    let stocks = [("005930", 100_u64), ("000660", 200)];
    let operator = server::shared_reads::ScreenerStore::open(&shared.path().join("operator.duckdb")).unwrap();
    let listing: Vec<ScreenerListing> = stocks
        .iter()
        .map(|&(code, _)| ScreenerListing { code: StockCode::parse(code).unwrap(), name: code.to_owned(), listed_on: Some(days[0]), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) })
        .collect();
    operator.replace_listing(&listing).unwrap();
    operator.extend_calendar(&days).unwrap();
    let writes: Vec<Write> = stocks
        .iter()
        .map(|&(code, close)| {
            let price = Price::from_centi(close * 100).unwrap();
            let bars = days.iter().map(|&day| DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(10) }).collect();
            Write::Replace { code: StockCode::parse(code).unwrap(), bars }
        })
        .collect();
    operator.write(&writes).unwrap();
    operator.set_last_day(days[2]).unwrap();
    let screener_copy = shared.path().join("screener-copy.duckdb");
    operator.export_copy(&screener_copy).unwrap();
    let rows = stocks.map(|(code, close)| SnapshotRow { code: code.into(), day: DAY.into(), current_won: close, base_won: close, open_won: close, high_won: close, low_won: close, volume: 1_000, traded_million_won: 10, traded_at: Some(now.unix()) });
    let body = SnapshotBody { closing: false, requested: 2, missing: 0, indices: vec![], stocks: rows.to_vec() };
    write_snapshot(shared.path(), Header::new(DataKind::SnapshotKrx, today, now.unix(), now.unix(), Vec::new()), body).unwrap();
    let config = ReadsConfig { shared_dir: shared.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: Some(screener_copy), snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(now)).unwrap();
    reads.refresh(shared.path()).await;
    reads.screener_copy().unwrap().0.tune_custom(server::screener::CustomTuning { limit: std::time::Duration::from_secs(600), history_limit: std::time::Duration::from_secs(600), ..Default::default() });
    let harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;
    Front { harness, _shared: shared }
}

async fn save(browser: &mut Browser, source: &str, read_version: i64, revision: i64) -> i64 {
    let body = json!({"id": "mine", "name": "내 조건", "source": source, "look": {"place": "price", "plots": []}, "revision": revision, "description": ""});
    let saved = browser.send(Method::PUT, "/v1/documents/custom_indicators/mine", &json!({"readVersion": read_version, "body": body}).to_string()).await;
    let (status, text) = answer(saved).await;
    assert_eq!(status, 200, "{text}");
    serde_json::from_str::<Value>(&text).unwrap()["version"].as_i64().unwrap()
}

fn screen(id: &str) -> Value {
    json!({"id": "S1", "name": "시험", "markets": [], "exclude": [], "conditions": [
        {"kind": "custom_indicator", "period": "D", "recentBars": 1, "indicatorId": id, "output": {"from": "variable", "name": "up"}, "test": {"kind": "holds"}}
    ]})
}

async fn run(browser: &mut Browser, id: &str) -> (u16, Value) {
    let (status, text) = answer(browser.send(Method::POST, "/api/screener/run", &screen(id).to_string()).await).await;
    (status, serde_json::from_str(&text).unwrap())
}

async fn past(browser: &mut Browser, id: &str) -> (u16, Value) {
    let request = json!({"screen": screen(id), "from": "2026-11-04", "to": "2026-11-06"});
    let (status, text) = answer(browser.send(Method::POST, "/api/screener/history", &request.to_string()).await).await;
    (status, serde_json::from_str(&text).unwrap())
}

fn symbols(body: &Value) -> Vec<&str> {
    body["rows"].as_array().unwrap_or_else(|| panic!("{body}")).iter().map(|row| row["symbol"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn each_account_screens_with_its_own_indicator_and_cannot_tell_whether_anothers_exists() {
    let front = front().await;
    let mut alice = front.harness.login("google", "alice").await;
    let mut bob = front.harness.login("google", "bob").await;
    let version = save(&mut alice, "up = close < 150\n", 0, 1).await;

    let (status, body) = run(&mut alice, "mine").await;
    assert_eq!((status, symbols(&body)), (200, vec!["005930"]), "{body}");
    let live = json!({"screen": screen("mine")}).to_string();
    let (status, text) = answer(alice.send(Method::POST, "/api/screener/live", &live).await).await;
    assert_eq!(status, 200, "{text}");

    let others = run(&mut bob, "mine").await;
    let missing = run(&mut bob, "nothing").await;
    assert_eq!(others, missing);
    assert_eq!((others.0, others.1["error"]["message"].as_str()), (400, Some(MISSING)));
    let (status, text) = answer(bob.send(Method::POST, "/api/screener/live", &live).await).await;
    assert_eq!((status, serde_json::from_str::<Value>(&text).unwrap()), (400, others.1.clone()));
    let (status, body) = past(&mut alice, "mine").await;
    assert_eq!((status, symbols(&body)), (200, vec!["005930"]), "{body}");
    assert_eq!(body["rows"][0]["signals"], json!([{"name": "up", "period": "D", "date": "2026-11-04"}]));
    assert_eq!(past(&mut bob, "mine").await, others);
    assert_eq!(past(&mut bob, "nothing").await, others);

    save(&mut bob, "up = close > 150\n", 0, 1).await;
    let (status, body) = run(&mut bob, "mine").await;
    assert_eq!((status, symbols(&body)), (200, vec!["000660"]), "{body}");
    let (status, body) = past(&mut bob, "mine").await;
    assert_eq!((status, symbols(&body)), (200, vec!["000660"]), "{body}");
    let (status, body) = run(&mut alice, "mine").await;
    assert_eq!((status, symbols(&body)), (200, vec!["005930"]), "{body}");

    let removed = alice.send(Method::DELETE, "/v1/documents/custom_indicators/mine", &json!({"readVersion": version}).to_string()).await;
    let (status, text) = answer(removed).await;
    assert_eq!(status, 200, "{text}");
    let tombstone = serde_json::from_str::<Value>(&text).unwrap()["version"].as_i64().unwrap();
    assert_eq!(run(&mut alice, "mine").await, missing);
    save(&mut alice, "up = close < 150\n", tombstone, 2).await;
    let (status, body) = run(&mut alice, "mine").await;
    assert_eq!((status, symbols(&body)), (200, vec!["005930"]), "{body}");
}

#[tokio::test]
async fn a_visitor_is_told_to_log_in_before_any_indicator_is_looked_up() {
    let front = front().await;
    let mut stranger = front.harness.browser();
    let mut answers = Vec::new();
    for id in ["mine", "nothing"] {
        answers.push(answer(stranger.send(Method::POST, "/api/screener/run", &screen(id).to_string()).await).await);
        let request = json!({"screen": screen(id), "from": "2026-11-04", "to": "2026-11-06"});
        answers.push(answer(stranger.send(Method::POST, "/api/screener/history", &request.to_string()).await).await);
    }
    assert_eq!(answers[0].0, 401, "{answers:?}");
    assert!(answers.iter().all(|answer| *answer == answers[0]), "{answers:?}");
    println!("{answers:?}");
}
