use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use browser_contract::UnixSeconds;
use browser_contract::market_overview::{GlobalIndexId, GlobalIndexQuote, MarketCalendarEvent, MarketCalendarImportance, MarketCalendarKind, MarketCalendarRegion, MarketCalendarTiming, UsIndexFuturesId, UsIndexFuturesQuote};
use domain::{KstDate, KstTime, TimeOfDay};
use market_time::Clock;
use serde_json::{Value, json};
use shared_data::{Broker, DataKind, GlobalIndicesBody, Header, MarketCalendarBody, MarketCalendarFeed, MarketCalendarFeedId, SourceKey, UsIndexFuturesBody, data_path, write_snapshot_at};
use shared_reads::{Reads, ReadsConfig};
use tower::ServiceExt;

const DAY: &str = "20261218";

fn config(dir: &Path) -> ReadsConfig {
    ReadsConfig {
        shared_dir: dir.to_owned(),
        poll: Duration::from_secs(1),
        financial_db: None,
        screener_db: None,
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: None,
        archive_dir: None,
        query: None,
        latest_reuse: Duration::ZERO,
    }
}

fn at(day: &str, hour: u32, minute: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::parse_yyyymmdd(day).unwrap(), TimeOfDay::hms(hour, minute, 0).unwrap())
}

fn work_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("shared-reads").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

struct Harness {
    reads: Arc<Reads>,
    app: Router,
    dir: tempfile::TempDir,
}

impl Harness {
    fn start() -> Harness {
        let dir = work_dir();
        let reads = Reads::new(&config(dir.path()), Clock::frozen(at(DAY, 10, 0))).unwrap();
        let app = reads.router(None);
        Harness { reads, app, dir }
    }

    async fn refresh(&self) {
        self.reads.refresh(self.dir.path()).await;
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
}

#[tokio::test]
async fn shared_reads_serves_empty_then_populated_global_indices_snapshot() {
    let h = Harness::start();
    h.refresh().await;

    let (status, empty) = h.get("/api/market-overview/global-indices").await;
    assert_eq!(status, 200);
    assert_eq!(empty, json!({"updatedAt": null, "items": []}));

    let as_of = at(DAY, 9, 59).unix();
    let items = vec![
        GlobalIndexQuote { id: GlobalIndexId::UsdKrw, price: 1435.5, change: 6.5, change_rate: 0.45, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Nasdaq, price: 19500.25, change: 120.5, change_rate: 0.62, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Sp500, price: 5950.1, change: -42.3, change_rate: -0.71, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Dow, price: 43828.06, change: -86.06, change_rate: -0.2, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Sox, price: 5120.0, change: 80.0, change_rate: 1.59, as_of: UnixSeconds(as_of) },
        GlobalIndexQuote { id: GlobalIndexId::Vix, price: 14.8, change: 0.0, change_rate: 0.0, as_of: UnixSeconds(as_of) },
    ];
    let header = Header::new(
        DataKind::GlobalIndices,
        KstDate::parse_yyyymmdd(DAY).unwrap(),
        as_of,
        as_of,
        vec![SourceKey { key_name: "rest-kis".into(), broker: Broker::Kis }],
    );
    write_snapshot_at(data_path(h.dir.path(), DataKind::GlobalIndices, DAY, "json"), header, GlobalIndicesBody { items }).unwrap();
    h.refresh().await;

    let (status, populated) = h.get("/api/market-overview/global-indices").await;
    assert_eq!(status, 200);
    assert_eq!(
        populated,
        json!({
            "updatedAt": as_of,
            "items": [
                {"id": "usd_krw", "price": 1435.5, "change": 6.5, "changeRate": 0.45, "asOf": as_of},
                {"id": "nasdaq", "price": 19500.25, "change": 120.5, "changeRate": 0.62, "asOf": as_of},
                {"id": "sp500", "price": 5950.1, "change": -42.3, "changeRate": -0.71, "asOf": as_of},
                {"id": "dow", "price": 43828.06, "change": -86.06, "changeRate": -0.2, "asOf": as_of},
                {"id": "sox", "price": 5120.0, "change": 80.0, "changeRate": 1.59, "asOf": as_of},
                {"id": "vix", "price": 14.8, "change": 0.0, "changeRate": 0.0, "asOf": as_of}
            ]
        })
    );
}

#[tokio::test]
async fn shared_reads_serves_empty_then_populated_us_index_futures_snapshot() {
    let h = Harness::start();
    h.refresh().await;

    let (status, empty) = h.get("/api/market-overview/us-index-futures").await;
    assert_eq!(status, 200);
    assert_eq!(empty, json!({"updatedAt": null, "items": []}));

    let as_of = at(DAY, 9, 50).unix();
    let header = Header::new(DataKind::UsIndexFutures, KstDate::parse_yyyymmdd(DAY).unwrap(), as_of, as_of, Vec::new());
    write_snapshot_at(data_path(h.dir.path(), DataKind::UsIndexFutures, DAY, "json"), header, UsIndexFuturesBody { items: vec![
        UsIndexFuturesQuote { id: UsIndexFuturesId::Nasdaq100, price: 28122.0, change: 3.75, change_rate: 0.01, as_of: UnixSeconds(as_of) },
        UsIndexFuturesQuote { id: UsIndexFuturesId::Sp500, price: 7370.25, change: -1.75, change_rate: -0.02, as_of: UnixSeconds(as_of) },
        UsIndexFuturesQuote { id: UsIndexFuturesId::Dow, price: 49972.0, change: -31.0, change_rate: -0.06, as_of: UnixSeconds(as_of) },
        UsIndexFuturesQuote { id: UsIndexFuturesId::Russell2000, price: 2705.2, change: -2.2, change_rate: -0.08, as_of: UnixSeconds(as_of) },
    ] }).unwrap();
    h.refresh().await;

    let (status, populated) = h.get("/api/market-overview/us-index-futures").await;
    assert_eq!(status, 200);
    assert_eq!(populated, json!({
        "updatedAt": as_of,
        "items": [
            {"id": "nasdaq100", "price": 28122.0, "change": 3.75, "changeRate": 0.01, "asOf": as_of},
            {"id": "sp500", "price": 7370.25, "change": -1.75, "changeRate": -0.02, "asOf": as_of},
            {"id": "dow", "price": 49972.0, "change": -31.0, "changeRate": -0.06, "asOf": as_of},
            {"id": "russell2000", "price": 2705.2, "change": -2.2, "changeRate": -0.08, "asOf": as_of}
        ]
    }));
}

#[tokio::test]
async fn shared_reads_serves_the_market_calendar_in_time_order() {
    let h = Harness::start();
    h.refresh().await;

    let (status, empty) = h.get("/api/market-overview/calendar").await;
    assert_eq!(status, 200);
    assert_eq!(empty, json!({"updatedAt": null, "events": []}));

    let as_of = at(DAY, 9, 50).unix();
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let event = |name: &str, timing| MarketCalendarEvent {
        day: browser_contract::KstDate(day),
        timing,
        region: MarketCalendarRegion::Korea,
        kind: MarketCalendarKind::Indicator,
        importance: MarketCalendarImportance::Normal,
        name: name.to_owned(),
        expected: false,
        source: "한국은행".to_owned(),
    };
    let feed = |id, events| MarketCalendarFeed { id, received_at: as_of, events };
    let header = Header::new(DataKind::MarketCalendar, day, as_of, as_of, Vec::new());
    write_snapshot_at(data_path(h.dir.path(), DataKind::MarketCalendar, DAY, "json"), header, MarketCalendarBody { feeds: vec![
        feed(MarketCalendarFeedId::YearlyTable, vec![event("밤 발표", MarketCalendarTiming::At { at: UnixSeconds(at(DAY, 22, 30).unix()) }), event("시각 미정", MarketCalendarTiming::Undecided)]),
        feed(MarketCalendarFeedId::Rules, vec![event("아침 발표", MarketCalendarTiming::At { at: UnixSeconds(at(DAY, 6, 0).unix()) }), event("휴장", MarketCalendarTiming::AllDay)]),
    ] }).unwrap();
    h.refresh().await;

    let (status, populated) = h.get("/api/market-overview/calendar").await;
    assert_eq!(status, 200);
    assert_eq!(populated["updatedAt"], as_of);
    let names: Vec<&str> = populated["events"].as_array().unwrap().iter().map(|event| event["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["휴장", "아침 발표", "시각 미정", "밤 발표"]);
    assert_eq!(populated["events"][3]["timing"], json!({"kind": "at", "at": at(DAY, 22, 30).unix()}));
}
