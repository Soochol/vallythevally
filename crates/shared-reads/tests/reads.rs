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
use contract::ticket::AccountId;
use shared_reads::{AccountDocuments, DocumentFuture, EtfFolders, ReadAccount, Reads, ReadsConfig};
use tower::ServiceExt;

const DAY: &str = "20261109";
const RECEIVED_AT: i64 = 1_792_000_000;
const KEEP_ALL: Excludes = Excludes { etf_etn: false, preferred: false };

struct Harness {
    reads: Arc<Reads>,
    app: Router,
    dir: tempfile::TempDir,
}

fn config(dir: &Path) -> ReadsConfig {
    ReadsConfig { shared_dir: dir.to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None }
}

fn clock() -> Clock {
    Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))
}

fn screener_copy(dir: &Path) -> std::path::PathBuf {
    let operator = server::shared_reads::ScreenerStore::open(&dir.join("operator.duckdb")).unwrap();
    let copy = dir.join("screener-copy.duckdb");
    operator.export_copy(&copy).unwrap();
    copy
}

fn work_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("shared-reads").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

struct Themes(serde_json::Value);

impl AccountDocuments for Themes {
    fn heatmap_themes(&self, account: AccountId) -> DocumentFuture<'_> {
        let body = (account == ALICE).then(|| self.0.clone());
        Box::pin(async move { Ok(body) })
    }
}

const ALICE: AccountId = AccountId::from_bytes([1; 16]);

impl Harness {
    fn start() -> Harness {
        let dir = work_dir();
        let reads = Reads::new(&config(dir.path()), clock()).unwrap();
        let app = reads.router(None);
        Harness { reads, app, dir }
    }

    fn with(config: impl FnOnce(&Path) -> ReadsConfig, documents: Option<Arc<dyn AccountDocuments>>) -> Harness {
        let dir = work_dir();
        let reads = Reads::new(&config(dir.path()), clock()).unwrap();
        let app = reads.router(documents).layer(axum::Extension(ReadAccount(ALICE)));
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
    for path in ["/api/market-overview/derived?market=kospi", "/api/market-overview/pro?market=kospi", "/api/market-overview/flow/intraday?market=kospi", "/api/symbols/005930/fundamentals", "/api/symbols/005930/financials", "/api/screener/status", "/api/etf/funds", "/api/heatmap/board"] {
        assert_eq!(h.get(path).await.0, 404, "{path}");
    }
}

#[tokio::test]
async fn financial_reads_are_not_prepared_until_the_symbol_dictionary_arrives() {
    let h = Harness::with(|dir| ReadsConfig { financial_db: Some(dir.join("financials.db")), ..config(dir) }, None);
    h.refresh().await;
    assert!(not_prepared(&h.get("/api/symbols/005930/financials?period=Y").await));
    assert!(not_prepared(&h.get("/api/symbols/005930/financial-source").await));
}

#[tokio::test]
async fn the_kinds_it_serves_are_read_and_others_are_not() {
    let h = Harness::start();
    let snapshot: server::shared_data::SnapshotBody = serde_json::from_value(json!({"closing": false, "requested": 0, "missing": 0, "stocks": [], "indices": []})).unwrap();
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotCombined, DAY, "json"), header(DataKind::SnapshotCombined), snapshot).unwrap();
    write_symbols(h.shared());
    h.refresh().await;
    assert!(h.reads.shared().snapshot_combined.current().is_some());
    assert!(h.reads.shared().symbols.current().is_some());
    assert!(h.reads.shared().probe.current().is_none());
}

fn snapshot_row(code: &str, current: u64, base: u64) -> server::shared_data::SnapshotRow {
    server::shared_data::SnapshotRow { code: code.into(), day: DAY.into(), current_won: current, base_won: base, open_won: base, high_won: current.max(base), low_won: current.min(base), volume: 100, traded_million_won: 500, traded_at: Some(RECEIVED_AT) }
}

fn write_snapshot(dir: &Path, rows: Vec<server::shared_data::SnapshotRow>) {
    let body = server::shared_data::SnapshotBody { closing: false, requested: u32::try_from(rows.len()).unwrap(), missing: 0, stocks: rows, indices: Vec::new() };
    write_snapshot_at(data_path(dir, DataKind::SnapshotCombined, DAY, "json"), header(DataKind::SnapshotCombined), body).unwrap();
}

#[tokio::test]
async fn the_heatmap_board_uses_the_accounts_theme_document_and_the_shared_snapshot() {
    let themes = json!({"revision": 3, "themes": [{"id": "t1", "name": "반도체", "symbols": ["005930", "000660"]}]});
    let h = Harness::with(config, Some(Arc::new(Themes(themes))));
    write_symbols(h.shared());
    write_snapshot(h.shared(), vec![snapshot_row("005930", 71_000, 70_000), snapshot_row("000660", 99_000, 100_000)]);
    h.refresh().await;
    let (status, board) = h.get("/api/heatmap/board").await;
    assert_eq!(status, 200, "{board}");
    assert_eq!(board["revision"], 3);
    let members = board["themes"][0]["members"].as_array().unwrap();
    assert_eq!(members.len(), 2, "{board}");
    assert!(members.iter().any(|member| member["symbol"] == "005930" && member["name"] == "삼성전자"), "{board}");
    assert_eq!(board["themes"][0]["missing"], json!([]), "{board}");
    assert_eq!(h.get("/api/heatmap/board?source=nope").await.0, 400);
    let (status, flow) = h.get("/api/heatmap/flow?symbols=005930,035720").await;
    assert_eq!(status, 200, "{flow}");
    assert_eq!(flow["notInThemes"], json!(["035720"]));
}

#[tokio::test]
async fn an_account_without_a_theme_document_gets_an_empty_board() {
    let h = Harness::with(config, Some(Arc::new(Themes(json!(null)))));
    let app = h.reads.router(Some(Arc::new(Themes(json!({}))))).layer(axum::Extension(ReadAccount(AccountId::from_bytes([2; 16]))));
    let response = app.oneshot(Request::get("/api/heatmap/board").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), 200);
    let body: Value = serde_json::from_slice(&to_bytes(response.into_body(), 1 << 20).await.unwrap()).unwrap();
    assert_eq!((body["revision"].as_u64(), body["themes"].as_array().map(Vec::len)), (Some(0), Some(0)));
}

#[tokio::test]
async fn the_screener_runs_only_from_shared_data_and_never_reaches_a_broker() {
    let h = Harness::with(|dir| ReadsConfig { screener_db: Some(screener_copy(dir)), ..config(dir) }, None);
    write_symbols(h.shared());
    h.refresh().await;
    let (status, screener) = h.get("/api/screener/status").await;
    assert_eq!(status, 200, "{screener}");
    let screen = json!({"id": "S1", "name": "시험 조건식", "markets": [], "exclude": [], "conditions": [{"kind": "new_high", "period": "D", "field": "high", "n": 5, "recentBars": 1}]});
    let run = h.send(Request::post("/api/screener/run").header("content-type", "application/json").body(Body::from(screen.to_string())).unwrap()).await;
    assert_eq!((run.0, run.1["error"]["code"].as_str()), (404, Some("not_prepared")), "빈 저장소는 거래일 달력이 없어 준비 전이다: {:?}", run.1);
    let oversized = Request::post("/api/screener/run").body(Body::from(" ".repeat(shared_reads::SCREEN_BODY_LIMIT + 1))).unwrap();
    assert_eq!(h.send(oversized).await.1["error"]["code"], "payload_too_large");
}

#[tokio::test]
async fn etf_reads_serve_the_catalog_from_folders_and_need_the_screener() {
    let folders = |dir: &Path| EtfFolders { pdf_dir: dir.join("etf-pdf"), shares_dir: dir.join("etf-shares") };
    let dir = work_dir();
    assert!(Reads::new(&ReadsConfig { etf: Some(folders(dir.path())), ..config(dir.path()) }, clock()).is_err());
    let h = Harness::with(|dir| ReadsConfig { screener_db: Some(screener_copy(dir)), etf: Some(folders(dir)), ..config(dir) }, None);
    h.reads.reload_etf().await;
    let (status, funds) = h.get("/api/etf/funds").await;
    assert_eq!(status, 200, "{funds}");
    assert!(funds["funds"].as_array().is_some());
    assert_eq!(h.get("/api/etf/funds/abc").await.0, 400);
}

#[tokio::test]
async fn a_missing_screener_copy_turns_off_only_the_screener_and_etf() {
    let h = Harness::with(|dir| ReadsConfig { screener_db: Some(dir.join("absent.duckdb")), etf: Some(EtfFolders { pdf_dir: dir.join("p"), shares_dir: dir.join("s") }), ..config(dir) }, None);
    write_symbols(h.shared());
    h.refresh().await;
    assert_eq!(h.get("/api/screener/status").await.0, 404);
    assert_eq!(h.get("/api/etf/funds").await.0, 404);
    assert_eq!(h.get("/api/symbols/005930").await.0, 200);
    assert!(!h.shared().join("absent.duckdb").exists(), "없는 사본을 새로 만들지 않는다");
}

#[tokio::test]
async fn a_theme_document_that_breaks_the_rules_is_refused_but_the_kiwoom_source_still_works() {
    let crowded: Vec<String> = (0..61).map(|n| format!("{:06}", 100_000 + n)).collect();
    let themes = json!({"revision": 1, "themes": [{"id": "t1", "name": "많음", "symbols": crowded}]});
    let h = Harness::with(config, Some(Arc::new(Themes(themes))));
    h.refresh().await;
    assert_eq!(h.get("/api/heatmap/board").await.1["error"]["code"], "bad_request");
    assert_eq!(h.get("/api/heatmap/board?source=kiwoom").await.0, 200);
    let broken = Harness::with(config, Some(Arc::new(Themes(json!({"owner": "alice"})))));
    assert_eq!(broken.get("/api/heatmap/board").await.0, 400);
    assert_eq!(broken.get("/api/heatmap/board?source=kiwoom").await.0, 200);
}

