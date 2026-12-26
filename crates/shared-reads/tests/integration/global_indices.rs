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
use shared_data::{DataKind, GlobalIndicesBody, Header, MarketCalendarBody, MarketCalendarFeed, MarketCalendarFeedId, UsIndexFuturesBody, data_path, write_snapshot_at};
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

fn quote(id: GlobalIndexId, price: f64, change: f64, change_rate: f64, as_of: i64) -> GlobalIndexQuote {
    GlobalIndexQuote { id, price, change, change_rate, as_of: UnixSeconds(as_of) }
}

fn write_indices(dir: &Path, kind: DataKind, as_of: i64, items: Vec<GlobalIndexQuote>) {
    let header = Header::new(kind, KstDate::parse_yyyymmdd(DAY).unwrap(), as_of, as_of, Vec::new());
    write_snapshot_at(data_path(dir, kind, DAY, "json"), header, GlobalIndicesBody { items }).unwrap();
}

fn old_kis_items(as_of: i64) -> Vec<GlobalIndexQuote> {
    vec![
        quote(GlobalIndexId::UsdKrw, 1435.5, 6.5, 0.45, as_of),
        quote(GlobalIndexId::Nasdaq, 19500.25, 120.5, 0.62, as_of),
        quote(GlobalIndexId::Vix, 14.8, 0.0, 0.0, as_of),
    ]
}

fn spot_items(as_of: i64) -> Vec<GlobalIndexQuote> {
    vec![
        quote(GlobalIndexId::Nasdaq, 25187.15, 158.19, 0.632, as_of),
        quote(GlobalIndexId::Sp500, 7430.93, 52.49, 0.7114, as_of),
        quote(GlobalIndexId::Dow, 50539.15, 432.65, 0.8635, as_of),
        quote(GlobalIndexId::Sox, 9743.25, -88.02, -0.8953, as_of),
        quote(GlobalIndexId::Russell2000, 2701.4, 12.62, 0.4694, as_of),
        quote(GlobalIndexId::Vix, 14.82, -0.86, -5.4847, as_of),
    ]
}

fn usd_krw_json(as_of: i64) -> Value {
    json!({"id": "usd_krw", "price": 1435.5, "change": 6.5, "changeRate": 0.45, "asOf": as_of})
}

fn spot_json(as_of: i64) -> Vec<Value> {
    vec![
        json!({"id": "nasdaq", "price": 25187.15, "change": 158.19, "changeRate": 0.632, "asOf": as_of}),
        json!({"id": "sp500", "price": 7430.93, "change": 52.49, "changeRate": 0.7114, "asOf": as_of}),
        json!({"id": "dow", "price": 50539.15, "change": 432.65, "changeRate": 0.8635, "asOf": as_of}),
        json!({"id": "sox", "price": 9743.25, "change": -88.02, "changeRate": -0.8953, "asOf": as_of}),
        json!({"id": "russell2000", "price": 2701.4, "change": 12.62, "changeRate": 0.4694, "asOf": as_of}),
        json!({"id": "vix", "price": 14.82, "change": -0.86, "changeRate": -5.4847, "asOf": as_of}),
    ]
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
async fn shared_reads_serves_only_usd_krw_from_the_old_file_and_then_merges_the_spot_indices() {
    let h = Harness::start();
    h.refresh().await;

    let (status, empty) = h.get("/api/market-overview/global-indices").await;
    assert_eq!(status, 200);
    assert_eq!(empty, json!({"updatedAt": null, "items": []}));

    let fx_at = at(DAY, 9, 59).unix();
    write_indices(h.dir.path(), DataKind::GlobalIndices, fx_at, old_kis_items(fx_at));
    h.refresh().await;
    let (status, body) = h.get("/api/market-overview/global-indices").await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({"updatedAt": fx_at, "items": [usd_krw_json(fx_at)]}));

    let spot_at = at(DAY, 10, 0).unix();
    write_indices(h.dir.path(), DataKind::UsSpotIndices, spot_at, spot_items(spot_at));
    h.refresh().await;
    let (status, body) = h.get("/api/market-overview/global-indices").await;
    assert_eq!(status, 200);
    let items = [vec![usd_krw_json(fx_at)], spot_json(spot_at)].concat();
    assert_eq!(body, json!({"updatedAt": spot_at, "items": items}));
}

#[tokio::test]
async fn shared_reads_serves_spot_indices_without_usd_krw() {
    let h = Harness::start();
    let spot_at = at(DAY, 6, 0).unix();
    write_indices(h.dir.path(), DataKind::UsSpotIndices, spot_at, spot_items(spot_at));
    h.refresh().await;

    let (status, body) = h.get("/api/market-overview/global-indices").await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({"updatedAt": spot_at, "items": spot_json(spot_at)}));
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
        market_cap_million_won: None,
    };
    let feed = |id, events| MarketCalendarFeed { id, received_at: as_of, events };
    let header = Header::new(DataKind::MarketCalendar, day, as_of, as_of, Vec::new());
    write_snapshot_at(data_path(h.dir.path(), DataKind::MarketCalendar, DAY, "json"), header, MarketCalendarBody { feeds: vec![
        feed(MarketCalendarFeedId::YearlyTable, vec![event("밤 발표", MarketCalendarTiming::At { at: UnixSeconds(at(DAY, 22, 30).unix()) }), event("시각 미정", MarketCalendarTiming::Undecided)]),
        feed(MarketCalendarFeedId::Rules, vec![event("아침 발표", MarketCalendarTiming::At { at: UnixSeconds(at(DAY, 6, 0).unix()) }), event("휴장", MarketCalendarTiming::AllDay)]),
    ], ..MarketCalendarBody::default() }).unwrap();
    h.refresh().await;

    let (status, populated) = h.get("/api/market-overview/calendar").await;
    assert_eq!(status, 200);
    assert_eq!(populated["updatedAt"], as_of);
    let names: Vec<&str> = populated["events"].as_array().unwrap().iter().map(|event| event["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["휴장", "아침 발표", "시각 미정", "밤 발표"]);
    assert_eq!(populated["events"][3]["timing"], json!({"kind": "at", "at": at(DAY, 22, 30).unix()}));
}
