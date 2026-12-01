use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use domain::{KstDate, KstTime, TimeOfDay};
use serde_json::{Value, json};
use server::api::{Excludes, Ranking, RankingMarket, Venue};
use server::clock::Clock;
use server::market_source::rankings::condition_key;
use server::shared_data::{
    Broker, ConditionEntry, ConditionState, DataKind, Header, ListedRow, OverviewBody, RankingsPartBody, ReceivedRanking, SharedRankingRow, SourceKey, SymbolsBody, data_path, part_path, write_snapshot_at,
};
use shared_reads::{Reads, ReadsConfig};
use tower::ServiceExt;

const DAY: &str = "20261109";
const RECEIVED_AT: i64 = 1_792_000_000;
const KEEP_ALL: Excludes = Excludes { etf_etn: false, preferred: false };

struct Harness {
    reads: Arc<Reads>,
    app: Router,
    dir: tempfile::TempDir,
}

impl Harness {
    fn start() -> Harness {
        let dir = tempfile::Builder::new().prefix("shared-reads").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
        let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None };
        let clock = Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()));
        let reads = Reads::new(&config, clock);
        let app = reads.router();
        Harness { reads, app, dir }
    }

    fn shared(&self) -> &Path {
        self.dir.path()
    }

    async fn refresh(&self) {
        self.reads.refresh(self.dir.path()).await;
    }

    async fn send(&self, request: Request<Body>) -> (u16, Value) {
        let response = self.app.clone().oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        self.send(Request::get(path).body(Body::empty()).unwrap()).await
    }

    async fn rank(&self, ranking: Ranking, pages: u8) -> (u16, Value) {
        let body = json!({"ranking": serde_json::to_value(ranking).unwrap(), "pages": pages, "trigger": "user"});
        self.send(Request::post("/api/rankings").header("content-type", "application/json").body(Body::from(body.to_string())).unwrap()).await
    }
}

fn header(kind: DataKind) -> Header {
    Header::new(kind, KstDate::parse_yyyymmdd(DAY).unwrap(), RECEIVED_AT, RECEIVED_AT, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }])
}

fn listed(code: &str, name: &str, market_code: &str) -> ListedRow {
    ListedRow {
        code: code.into(),
        name: name.into(),
        market_code: market_code.into(),
        company_class_name: String::new(),
        nxt_enable: "Y".into(),
        reg_day: "19750611".into(),
        audit_info: "정상".into(),
        list_count: "1000".into(),
    }
}

fn write_symbols(dir: &Path) {
    let body = SymbolsBody { rows: vec![listed("005930", "삼성전자", "0"), listed("000660", "SK하이닉스", "0"), listed("069500", "KODEX 200", "8")] };
    write_snapshot_at(data_path(dir, DataKind::Symbols, DAY, "json"), header(DataKind::Symbols), body).unwrap();
}

fn not_prepared(answer: &(u16, Value)) -> bool {
    answer.0 == 404 && answer.1["error"]["code"] == "not_prepared"
}

#[tokio::test]
async fn symbols_come_from_the_collector_dictionary_and_are_not_prepared_before_it() {
    let h = Harness::start();
    h.refresh().await;
    assert!(not_prepared(&h.get("/api/symbols/005930").await));
    assert_eq!(h.get("/api/symbols/bad").await.1["error"]["code"], "bad_request");
    assert!(not_prepared(&h.get("/api/symbols?q=%EC%82%BC%EC%84%B1").await));
    write_symbols(h.shared());
    h.refresh().await;
    let (status, found) = h.get("/api/symbols?q=%EC%82%BC%EC%84%B1").await;
    assert_eq!(status, 200, "{found}");
    assert_eq!(found.as_array().unwrap().iter().map(|info| info["code"].as_str().unwrap()).collect::<Vec<_>>(), vec!["005930"]);
    let (status, one) = h.get("/api/symbols/069500").await;
    assert_eq!((status, one["name"].as_str(), one["kind"].as_str()), (200, Some("KODEX 200"), Some("etf")), "{one}");
    let (status, etfs) = h.get("/api/symbols?q=KODEX&kind=etf").await;
    assert_eq!((status, etfs.as_array().map(Vec::len)), (200, Some(1)));
    assert_eq!(h.get("/api/symbols/999999").await.1["error"]["code"], "unknown_symbol");
    assert_eq!(h.get("/api/symbols?q=a&market=nyse").await.0, 400);
}

fn trade_amount() -> Ranking {
    Ranking::TradeAmount { market: RankingMarket::All, venue: Venue::Combined, excludes: KEEP_ALL, exclude_managed: false }
}

fn row(code: &str) -> SharedRankingRow {
    serde_json::from_value(json!({"code": code, "name": format!("판{code}"), "price": 1000, "changeRate": 0.5, "figures": {"kind": "tradeAmount", "tradeAmount": 7, "volume": 3, "placesGained": null}})).unwrap()
}

fn write_rankings(dir: &Path, codes: &[&str]) {
    let last = ReceivedRanking { rows: codes.iter().map(|code| row(code)).collect(), pages: 1, end: true, limited: false, received_at: RECEIVED_AT, broker: Broker::Kiwoom, page_rows: vec![u32::try_from(codes.len()).unwrap()] };
    let entry = ConditionEntry { key: condition_key(&trade_amount()), state: ConditionState::Ready, last: Some(last) };
    write_snapshot_at(part_path(dir, DAY, "rest-01"), header(DataKind::Rankings), RankingsPartBody { period_secs: 10, pages: 5, conditions: vec![entry] }).unwrap();
}

#[tokio::test]
async fn a_prepared_ranking_is_answered_from_the_board_and_anything_else_is_not_prepared() {
    let h = Harness::start();
    write_symbols(h.shared());
    h.refresh().await;
    assert!(not_prepared(&h.rank(trade_amount(), 1).await));
    write_rankings(h.shared(), &["005930", "000660"]);
    h.refresh().await;
    let (status, page) = h.rank(trade_amount(), 1).await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["rows"].as_array().unwrap().iter().map(|row| row["code"].as_str().unwrap()).collect::<Vec<_>>(), vec!["005930", "000660"]);
    assert_eq!((page["fetchedAt"].as_i64(), page["source"].as_str()), (Some(RECEIVED_AT), Some("kiwoom")));
    assert!(not_prepared(&h.rank(trade_amount(), 6).await));
    let gainers = Ranking::Gainers { market: RankingMarket::All, venue: Venue::Combined, include_limit: true, min_trade_amount: server::api::MinTradeAmount::Any, excludes: KEEP_ALL, exclude_managed: false };
    assert!(not_prepared(&h.rank(gainers, 1).await));
    let oversized = Request::post("/api/rankings").header("content-type", "application/json").body(Body::from(" ".repeat(shared_reads::RANKING_BODY_LIMIT + 1))).unwrap();
    let (status, body) = h.send(oversized).await;
    assert_eq!((status, body["error"]["code"].as_str()), (413, Some("payload_too_large")), "{body}");
    assert_eq!(h.send(Request::post("/api/rankings").body(Body::from("{")).unwrap()).await.0, 400);
}

fn context(market: &str) -> Value {
    json!({"market": market, "phase": "regular", "receivedAt": RECEIVED_AT, "source": "kiwoom"})
}

fn index_card(market: &str, level: f64) -> Value {
    json!({"context": context(market), "index": {"status": "ok", "value": {"code": "001", "name": "종합", "level": level, "changeRate": 0.5, "breadth": {"rising": 1, "flat": 2, "falling": 3, "upperLimit": 4, "lowerLimit": 5}, "tradeValueEok": 9.0, "volatility": null}}})
}

fn turnover_card(market: &str, period: &str, value: f64) -> Value {
    json!({"context": context(market), "period": period, "days": {"status": "ok", "value": [{"date": "2026-11-06", "tradeValueEok": value}]}})
}

#[tokio::test]
async fn market_overview_cards_come_from_the_board_and_a_missing_card_is_not_prepared() {
    let h = Harness::start();
    let cards = |market: &str, level: f64| json!({"index": index_card(market, level), "turnover": [turnover_card(market, "5", 5.0), turnover_card(market, "20", 20.0)], "flow": []});
    let body: OverviewBody = serde_json::from_value(json!({"kospi": cards("kospi", 2500.0), "kosdaq": cards("kosdaq", 800.0)})).unwrap();
    write_snapshot_at(data_path(h.shared(), DataKind::MarketOverview, DAY, "json"), header(DataKind::MarketOverview), body).unwrap();
    h.refresh().await;
    assert_eq!(h.get("/api/market-overview/index?market=kosdaq").await, (200, index_card("kosdaq", 800.0)));
    assert_eq!(h.get("/api/market-overview/turnover?market=kospi&period=5").await, (200, turnover_card("kospi", "5", 5.0)));
    assert!(not_prepared(&h.get("/api/market-overview/turnover?market=kospi&period=60").await));
    assert!(not_prepared(&h.get("/api/market-overview/sectors?market=kospi").await));
    assert!(not_prepared(&h.get("/api/market-overview/streaks?market=kospi").await));
    assert!(not_prepared(&h.get("/api/market-overview/flow?market=kospi").await));
    assert!(not_prepared(&h.get("/api/market-overview/themes").await));
    assert!(not_prepared(&h.get("/api/market-overview/vi?scope=all").await));
    assert_eq!(h.get("/api/market-overview/index").await.0, 400);
}

#[tokio::test]
async fn only_the_shared_read_routes_exist() {
    let h = Harness::start();
    for path in ["/api/market-overview/derived?market=kospi", "/api/market-overview/pro?market=kospi", "/api/market-overview/flow/intraday?market=kospi", "/api/symbols/005930/fundamentals", "/api/symbols/005930/financials", "/api/screener/status"] {
        assert_eq!(h.get(path).await.0, 404, "{path}");
    }
}

#[tokio::test]
async fn financial_reads_are_not_prepared_until_the_symbol_dictionary_arrives() {
    let dir = tempfile::Builder::new().prefix("shared-reads").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: Some(dir.path().join("financials.db")) };
    let reads = Reads::new(&config, Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap())));
    reads.refresh(dir.path()).await;
    let h = Harness { app: reads.router(), reads, dir };
    assert!(not_prepared(&h.get("/api/symbols/005930/financials?period=Y").await));
    assert!(not_prepared(&h.get("/api/symbols/005930/financial-source").await));
}

#[tokio::test]
async fn only_the_kinds_it_serves_are_read_into_memory() {
    let h = Harness::start();
    let snapshot: server::shared_data::SnapshotBody = serde_json::from_value(json!({"closing": false, "requested": 0, "missing": 0, "stocks": [], "indices": []})).unwrap();
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotCombined, DAY, "json"), header(DataKind::SnapshotCombined), snapshot).unwrap();
    write_symbols(h.shared());
    h.refresh().await;
    assert!(h.reads.shared().snapshot_combined.current().is_none());
    assert!(h.reads.shared().symbols.current().is_some());
}

