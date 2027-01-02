use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use axum::response::IntoResponse;
use domain::{KstDate, KstTime, TimeOfDay};
use serde_json::{Value, json};
use browser_contract::{Excludes, Ranking, RankingMarket, Venue};
use market_time::Clock;
use broker_io::market_source::rankings::{Demand, RankedRow, RankingChoices, RankingError, RankingFetch, RankingKind, RankingSource, condition_key};
use shared_data::{
    Broker, ClosedQuotes, ConditionEntry, ConditionState, DataKind, Header, Ladder, LevelQty, ListedRow, MICRO_LIVE_FORMAT_VERSION, MicroLiveRow, MicroLiveSnapshot, OverviewBody, QuoteMinute, RankingsPartBody, ReceivedRanking, SharedRankingRow, SourceKey, SymbolsBody, VenueQuote, closed_day_dir, data_path, part_path, write_closed_quotes, write_micro_live, write_snapshot_at,
};
use contract::ticket::AccountId;
use shared_reads::{AccountDocuments, DocumentFuture, EtfFolders, ReadAccount, Reads, ReadsConfig};
use tower::ServiceExt;

use crate::brief_writer::{evening_brief, publish_brief};
use crate::story_writer::publish_stories;

const DAY: &str = "20261109";
const RECEIVED_AT: i64 = 1_792_000_000;
const KEEP_ALL: Excludes = Excludes { etf_etn: false, preferred: false };

struct Harness {
    reads: Arc<Reads>,
    app: Router,
    dir: tempfile::TempDir,
}

fn config(dir: &Path) -> ReadsConfig {
    ReadsConfig { shared_dir: dir.to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO }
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

    fn recommended_themes(&self) -> DocumentFuture<'_> {
        Box::pin(async move { Ok(Some(json!({"revision": 7, "themes": [{"id": "c1", "name": "추천", "symbols": ["005930"]}]}))) })
    }

    fn custom_indicator<'a>(&'a self, _: AccountId, _: &'a str) -> DocumentFuture<'a> {
        Box::pin(async move { Ok(None) })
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
        state: if code == "005930" { "증거금20%|담보대출|신용가능".into() } else { String::new() },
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
    assert_eq!(found[0]["marginRate"], 20, "검색으로 고른 종목도 증거금률을 안다: {found}");
    assert_eq!(h.get("/api/symbols/005930").await.1["marginRate"], 20);
    let (status, one) = h.get("/api/symbols/069500").await;
    assert!(one.get("marginRate").is_none(), "목록에 없으면 싣지 않는다: {one}");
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
    let gainers = Ranking::Gainers { market: RankingMarket::All, venue: Venue::Combined, include_limit: true, min_trade_amount: browser_contract::MinTradeAmount::Any, excludes: KEEP_ALL, exclude_managed: false };
    assert!(not_prepared(&h.rank(gainers, 1).await));
    let oversized = Request::post("/api/rankings").header("content-type", "application/json").body(Body::from(" ".repeat(shared_reads::RANKING_BODY_LIMIT + 1))).unwrap();
    let (status, body) = h.send(oversized).await;
    assert_eq!((status, body["error"]["code"].as_str()), (413, Some("payload_too_large")), "{body}");
    assert_eq!(h.send(Request::post("/api/rankings").body(Body::from("{")).unwrap()).await.0, 400);
}

#[tokio::test]
async fn excluding_managed_stocks_filters_the_prepared_board_by_the_symbol_dictionary() {
    let h = Harness::start();
    let managed = ListedRow { audit_info: "관리종목|거래정지".into(), ..listed("000660", "가상관리", "0") };
    let body = SymbolsBody { rows: vec![listed("005930", "삼성전자", "0"), managed, listed("069500", "KODEX 200", "8"), listed("035420", "NAVER", "0")] };
    write_snapshot_at(data_path(h.shared(), DataKind::Symbols, DAY, "json"), header(DataKind::Symbols), body).unwrap();
    write_rankings(h.shared(), &["005930", "000660", "069500", "035420"]);
    h.refresh().await;
    let without_managed = |excludes| Ranking::TradeAmount { market: RankingMarket::All, venue: Venue::Combined, excludes, exclude_managed: true };
    let shown = |page: &Value| page["rows"].as_array().unwrap().iter().map(|row| (row["rank"].as_u64().unwrap(), row["code"].as_str().unwrap().to_owned())).collect::<Vec<_>>();
    let (status, page) = h.rank(without_managed(KEEP_ALL), 1).await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(shown(&page), [(1, "005930".to_owned()), (2, "069500".to_owned()), (3, "035420".to_owned())]);
    assert_eq!(page["hidden"], 1);
    let (_, page) = h.rank(without_managed(Excludes { etf_etn: true, preferred: false }), 1).await;
    assert_eq!(shown(&page), [(1, "005930".to_owned()), (2, "035420".to_owned())]);
    assert_eq!(page["hidden"], 2);
    let (_, page) = h.rank(trade_amount(), 1).await;
    assert_eq!(shown(&page).len(), 4, "빼기를 끄면 관리종목도 보인다: {page}");
    assert!(not_prepared(&h.rank(without_managed(KEEP_ALL), 6).await));
}

fn context(market: &str) -> Value {
    json!({"market": market, "phase": "regular", "receivedAt": RECEIVED_AT, "source": "kiwoom"})
}

fn index_card(market: &str, level: f64) -> Value {
    json!({"context": context(market), "index": {"status": "ok", "value": {"code": "001", "name": "종합", "level": level, "changeRate": 0.5, "breadth": {"rising": 1, "flat": 2, "falling": 3, "upperLimit": 4, "lowerLimit": 5}, "tradeValueEok": 9.0, "volatility": null}}})
}

fn index_card_with_investors(market: &str, level: f64) -> Value {
    json!({"context": context(market), "index": {"status": "ok", "value": {"code": "001", "name": "종합", "level": level, "changeRate": 0.5, "breadth": {"rising": 1, "flat": 2, "falling": 3, "upperLimit": 4, "lowerLimit": 5}, "tradeValueEok": 9.0, "volatility": null}}, "investors": {"status": "ok", "value": {"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}}})
}

fn turnover_card(market: &str, period: &str, value: f64) -> Value {
    json!({"context": context(market), "period": period, "days": {"status": "ok", "value": [{"date": "2026-11-06", "tradeValueEok": value}]}})
}

#[tokio::test]
async fn market_overview_cards_come_from_the_board_and_a_missing_card_is_not_prepared() {
    let h = Harness::start();
    let body: OverviewBody = serde_json::from_value(json!({
        "kospi": {"index": index_card_with_investors("kospi", 2500.0), "turnover": [turnover_card("kospi", "5", 5.0), turnover_card("kospi", "20", 20.0)], "flow": []},
        "kosdaq": {"index": index_card("kosdaq", 800.0), "turnover": [turnover_card("kosdaq", "5", 5.0), turnover_card("kosdaq", "20", 20.0)], "flow": []}
    })).unwrap();
    write_snapshot_at(data_path(h.shared(), DataKind::MarketOverview, DAY, "json"), header(DataKind::MarketOverview), body).unwrap();
    h.refresh().await;
    assert_eq!(h.get("/api/market-overview/index?market=kospi").await, (200, index_card_with_investors("kospi", 2500.0)));
    assert_eq!(h.get("/api/market-overview/index?market=kosdaq").await, (200, index_card("kosdaq", 800.0)));
    assert_eq!(h.get("/api/market-overview/turnover?market=kospi&period=5").await, (200, turnover_card("kospi", "5", 5.0)));
    assert!(not_prepared(&h.get("/api/market-overview/turnover?market=kospi&period=60").await));
    assert!(not_prepared(&h.get("/api/market-overview/sectors?market=kospi").await));
    assert!(not_prepared(&h.get("/api/market-overview/streaks?market=kospi").await));
    assert!(not_prepared(&h.get("/api/market-overview/flow?market=kospi").await));
    assert!(not_prepared(&h.get("/api/market-overview/themes").await));
    assert_eq!(h.get("/api/market-overview/index").await.0, 400);
}

#[tokio::test]
async fn only_the_shared_read_routes_exist() {
    let h = Harness::start();
    for path in ["/api/market-overview/vi", "/api/market-overview/vi?scope=all", "/api/symbols/005930/fundamentals", "/api/symbols/005930/financials", "/api/screener/status", "/api/etf/funds", "/api/heatmap/board", "/api/bars?symbol=005930&period=1m", "/api/bars/jump?symbol=005930&period=D&date=20261105", "/api/symbols/005930/order-book", "/api/symbols/005930/trades", "/api/kiwoom-themes"] {
        let answer = h.get(path).await;
        assert_eq!(answer.0, 404, "{path}");
        assert!(!not_prepared(&answer), "{path}: {answer:?}");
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
async fn quote_cells_from_the_collector_become_ready_after_a_refresh() {
    let h = Harness::start();
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let mut writer = shared_data::LiveQuoteCellWriter::open(h.shared(), DAY, "rest-01", clock().now().unix()).unwrap();
    let cell = shared_data::QuoteCell { ask_price_won: 70_100, ask_qty: 10_000, bid_price_won: 70_000, bid_qty: 9_000, tot_ask: 80_000, tot_bid: 20_000 };
    writer.append_cell("005930", 9 * 60 + 59, 9 * 3600 + 59 * 60 + 59, cell).unwrap();
    h.refresh().await;
    assert!(h.reads.shared().is_ready(DataKind::QuoteCellLive));
    assert_eq!(h.reads.shared().quote_cells.day(), Some(day));
}

#[tokio::test]
async fn only_the_kinds_the_collector_wrote_become_ready() {
    let h = Harness::start();
    let snapshot: shared_data::SnapshotBody = serde_json::from_value(json!({"closing": false, "requested": 0, "missing": 0, "stocks": [], "indices": []})).unwrap();
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotCombined, DAY, "json"), header(DataKind::SnapshotCombined), snapshot).unwrap();
    write_symbols(h.shared());
    h.refresh().await;
    assert!(h.reads.shared().snapshot_combined.current().is_some());
    assert!(h.reads.shared().symbols.current().is_some());
    assert!(h.reads.shared().probe.current().is_none());
}

fn snapshot_row(code: &str, current: u64, base: u64) -> shared_data::SnapshotRow {
    shared_data::SnapshotRow { code: code.into(), day: DAY.into(), current_won: current, base_won: base, open_won: base, high_won: current.max(base), low_won: current.min(base), volume: 100, traded_million_won: 500, traded_at: Some(RECEIVED_AT) }
}

fn write_snapshot(dir: &Path, rows: Vec<shared_data::SnapshotRow>) {
    let body = shared_data::SnapshotBody { closing: false, requested: u32::try_from(rows.len()).unwrap(), missing: 0, stocks: rows, indices: Vec::new() };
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
async fn the_watch_day_lines_follow_the_shared_minutes_against_the_previous_close() {
    let h = Harness::with(config, None);
    write_symbols(h.shared());
    write_snapshot(h.shared(), vec![snapshot_row("005930", 702, 700)]);
    write_minutes(h.shared(), &[collected(540, 690.0, 700.0, 680.0, 693.0, 9), collected(551, 700.0, 710.0, 690.0, 707.0, 3)]);
    h.refresh().await;
    let (status, page) = h.get("/api/watch/day?symbols=005930,000660").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["lines"], json!([{"symbol": "005930", "startMinute": 540, "rates": [-1.0, -1.0, 1.0]}]), "{page}");
}

#[tokio::test]
async fn the_ranking_flow_ranks_the_shared_minutes_and_keeps_out_what_the_ranking_leaves_out() {
    let h = Harness::with(config, None);
    write_symbols(h.shared());
    write_snapshot(h.shared(), vec![snapshot_row("005930", 707, 700), snapshot_row("000660", 990, 900), snapshot_row("069500", 500, 500)]);
    let bar = |symbol: &str, minute: u16, close: f64, volume: i64| {
        let mut bar = collected(minute, close, close, close, close, volume);
        bar["symbol"] = json!(symbol);
        bar
    };
    write_minutes(h.shared(), &[bar("005930", 540, 707.0, 50), bar("000660", 547, 990.0, 80), bar("069500", 540, 500.0, 900)]);
    h.refresh().await;
    let ask = |ranking: Value| Request::post("/api/rankings/flow").header("content-type", "application/json").body(Body::from(json!({"ranking": ranking}).to_string())).unwrap();
    let volume = json!({"kind": "tradeVolume", "market": "all", "venue": "combined", "session": "all", "excludes": {"etfEtn": true, "preferred": false}, "excludeManaged": false});
    let (status, page) = h.send(ask(volume)).await;
    assert_eq!(status, 200, "{page}");
    assert_eq!((page["startMinute"].as_u64(), page["cellMinutes"].as_u64()), (Some(540), Some(5)));
    assert_eq!(page["lines"], json!([
        {"symbol": "000660", "name": "SK하이닉스", "changeRate": 10.0, "ranks": [0, 1], "values": [0.0, 80.0]},
        {"symbol": "005930", "name": "삼성전자", "changeRate": 1.0, "ranks": [1, 2], "values": [50.0, 50.0]},
    ]), "{page}");
    let (status, page) = h.send(ask(json!({"kind": "mostViewed", "span": "minute1", "excludes": {"etfEtn": true, "preferred": false}}))).await;
    assert_eq!((status, page["date"].is_null()), (200, true), "지난 순위가 없는 종류: {page}");
    assert_eq!(h.send(Request::post("/api/rankings/flow").body(Body::from("{")).unwrap()).await.0, 400);
}

#[tokio::test]
async fn the_whale_reads_add_up_the_recorded_trades_and_ask_for_a_known_minimum() {
    let h = Harness::with(config, None);
    let write = |day: &str, trades: &[(u32, &str, i64)]| {
        let mut records: Vec<_> = trades
            .iter()
            .map(|&(sec, symbol, signed_won)| shared_data::WhaleLogRecord {
                seq: 0,
                at_ms: 0,
                sec,
                symbol: symbol.to_owned(),
                side: if signed_won > 0 { shared_data::WhaleLogSide::Buy } else { shared_data::WhaleLogSide::Sell },
                price_won: 1_000,
                qty: signed_won.unsigned_abs() / 1_000,
                amount_won: signed_won.abs(),
                venue: shared_data::WhaleLogVenue::Krx,
            })
            .collect();
        shared_data::WhaleLogWriter::open(&shared_data::whale_log_path(h.shared(), day, "collect-01")).unwrap().append_next_batch(&mut records).unwrap();
    };
    write("20261106", &[(36_000, "005930", -70_000_000)]);
    write(DAY, &[(32_400, "005930", 60_000_000), (32_760, "005930", 20_000_000), (32_820, "000660", -90_000_000)]);
    let (status, page) = h.get("/api/whales/flow?minWon=50000000").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page, json!({"earlierDays": ["2026-11-06"], "stocks": [
        {"symbol": "000660", "earlierNetWon": [0], "hourNetWon": -90_000_000, "tenMinutesNetWon": -90_000_000},
        {"symbol": "005930", "earlierNetWon": [-70_000_000], "hourNetWon": 60_000_000, "tenMinutesNetWon": 60_000_000},
    ]}));
    let (status, lines) = h.get("/api/whales/lines?minWon=10000000&symbols=005930").await;
    assert_eq!(status, 200, "{lines}");
    assert_eq!(lines, json!({"startMinute": 540, "endMinute": 548, "cellMinutes": 5, "lines": [{"symbol": "005930", "netWon": [60_000_000, 80_000_000]}]}));
    assert_eq!(h.get("/api/whales/flow?minWon=7").await.0, 400);
    assert_eq!(h.get("/api/whales/lines?symbols=005930").await.0, 400);
}

#[tokio::test]
async fn the_investor_sides_read_joins_the_stored_buys_sells_and_foreign_weight() {
    use domain::{StockCode, Venue};
    use server::history::{BasisPoints, DataKind as HistoryKind, FillBound, ForeignHoldingDay, HistoryWriter, InvestorDay, InvestorFlows, InvestorSide, InvestorUnit};
    let h = Harness::with(config, None);
    assert_eq!(h.get("/api/symbols/005930/investor-sides").await, (200, json!({"symbol": "005930", "days": []})));
    let day = KstDate::parse_yyyymmdd("20261106").unwrap();
    let stock = StockCode::parse("005930").unwrap();
    let bound = FillBound { filled_from: day, earliest: None };
    let writer = HistoryWriter::open(&h.shared().join("history").join("history.db")).await.unwrap();
    let rows = [(InvestorSide::Buy, InvestorUnit::Amount, 900), (InvestorSide::Buy, InvestorUnit::Quantity, 9), (InvestorSide::Sell, InvestorUnit::Amount, 400), (InvestorSide::Sell, InvestorUnit::Quantity, 5)]
        .map(|(side, unit, foreign)| InvestorDay { day, side, unit, flows: InvestorFlows { foreign: Some(foreign), ..InvestorFlows::default() } });
    writer.put_investor_days_and_extend(stock, Venue::Krx, &rows, bound).await.unwrap();
    writer.put_foreign_days_and_extend(stock, &[ForeignHoldingDay { day, shares: 1, weight: BasisPoints::new(4_550).unwrap() }], bound).await.unwrap();
    writer.advance_seal(HistoryKind::Investor, day).await.unwrap();
    writer.advance_seal(HistoryKind::ForeignHolding, day).await.unwrap();
    let (status, sides) = h.get("/api/symbols/005930/investor-sides").await;
    assert_eq!(status, 200, "{sides}");
    assert_eq!(sides["days"], json!([{"day": "2026-11-06", "individual": null, "foreign": {"boughtWon": 900, "boughtShares": 9, "soldWon": 400, "soldShares": 5}, "foreignWeightBp": 4550}]));
    assert_eq!(h.get("/api/symbols/IDX:001/investor-sides").await.0, 400);
}

fn leading_sector_day(date: &str) -> Value {
    let star = |met: bool| json!({"met": met, "reason": "이유"});
    let member = |symbol: &str, name: &str| json!({"symbol": symbol, "name": name, "price": 50_000.0, "changeRate": 4.0, "highRate": 9.0, "tradedMillionWon": 1_200});
    json!({"date": date, "asOf": 1_794_000_000, "sectors": [{
        "name": "반도체", "summary": "새 공장을 짓기로 해, 장비 주문이 늘 수 있습니다",
        "article": {"press": "가나일보", "url": "https://news.example/1", "date": date},
        "stars": {"recent": star(true), "settled": star(true), "direct": star(false), "money": star(false), "newMarket": star(true)},
        "members": [member("005930", "삼성전자"), member("035720", "카카오")],
    }]})
}

#[tokio::test]
async fn leading_sectors_show_current_quotes_only_on_the_day_they_were_written_for() {
    let h = Harness::start();
    assert_eq!(h.get("/api/heatmap/leading-sectors").await, (200, json!({"today": KstDate::parse_yyyymmdd(DAY).unwrap().to_string(), "isToday": false, "isShownDay": false, "latest": null, "intraday": null})));
    let folder = h.shared().join("leading-sectors");
    std::fs::create_dir_all(&folder).unwrap();
    write_symbols(h.shared());
    write_snapshot(h.shared(), vec![shared_data::SnapshotRow { high_won: 77_000, ..snapshot_row("005930", 71_000, 70_000) }]);
    h.refresh().await;

    let past = leading_sector_day("2026-01-05");
    std::fs::write(folder.join("20260105.json"), past.to_string()).unwrap();
    let (status, body) = h.get("/api/heatmap/leading-sectors").await;
    assert_eq!((status, &body["isToday"], &body["isShownDay"], &body["latest"]), (200, &json!(false), &json!(false), &past), "{body}");

    let date = KstDate::parse_yyyymmdd(DAY).unwrap().to_string();
    std::fs::write(folder.join(format!("{DAY}.json")), leading_sector_day(&date).to_string()).unwrap();
    let (status, body) = h.get("/api/heatmap/leading-sectors").await;
    assert_eq!((status, &body["isToday"], &body["isShownDay"]), (200, &json!(true), &json!(true)), "{body}");
    let members = &body["latest"]["sectors"][0]["members"];
    assert_eq!(members[0]["price"], 71_000.0, "{body}");
    assert!((members[0]["changeRate"].as_f64().unwrap() - 100.0 / 70.0).abs() < 1e-9, "{body}");
    assert!((members[0]["highRate"].as_f64().unwrap() - 10.0).abs() < 1e-9, "{body}");
    assert_eq!(members[1]["price"], 50_000.0, "시세가 없는 종목은 저장된 값을 쓴다: {body}");
    assert_eq!(h.get("/api/heatmap/leading-sectors?venue=nope").await.0, 400);

    std::fs::write(folder.join(format!("{DAY}.json")), "{").unwrap();
    assert_eq!(h.get("/api/heatmap/leading-sectors").await.0, 503);
}

#[tokio::test]
async fn sectors_found_during_the_day_are_shown_until_the_evening_analysis_names_them() {
    let h = Harness::start();
    write_symbols(h.shared());
    write_snapshot(h.shared(), vec![snapshot_row("005930", 71_000, 70_000)]);
    h.refresh().await;
    let date = KstDate::parse_yyyymmdd(DAY).unwrap().to_string();
    let article = json!({"kind": "news", "article": {"date": date, "seq": "1", "pressCode": "01", "categoryCode": "02"}});
    let reason = json!({"summary": "공급 계약", "press": "가나일보", "date": date, "article": article});
    let sector = |name: &str, reason: &Value| json!({"name": name, "since": 1_794_000_000, "reason": reason, "members": leading_sector_day(&date)["sectors"][0]["members"]});
    let day = json!({"date": date, "asOf": 1_794_000_000, "sectors": [sector("반도체", &reason), sector("로봇", &reason), sector("원전", &Value::Null)]});
    let (evening, intraday) = (h.shared().join("leading-sectors"), h.shared().join("leading-sectors-intraday"));
    std::fs::create_dir_all(&evening).unwrap();
    std::fs::create_dir_all(&intraday).unwrap();
    std::fs::write(intraday.join(format!("{DAY}.json")), day.to_string()).unwrap();
    let names = |body: &Value| body["intraday"]["sectors"].as_array().unwrap().iter().map(|sector| sector["name"].as_str().unwrap().to_owned()).collect::<Vec<_>>();

    let (status, body) = h.get("/api/heatmap/leading-sectors").await;
    assert_eq!((status, &body["latest"], names(&body)), (200, &Value::Null, vec!["반도체".to_owned(), "로봇".to_owned(), "원전".to_owned()]), "{body}");
    assert_eq!(body["intraday"]["sectors"][0]["members"][0]["price"], 71_000.0, "{body}");

    std::fs::write(evening.join(format!("{DAY}.json")), leading_sector_day(&date).to_string()).unwrap();
    let (_, body) = h.get("/api/heatmap/leading-sectors").await;
    assert_eq!(names(&body), ["로봇"], "저녁 분석에 든 섹터와 이유를 못 찾은 섹터는 뺀다: {body}");

    std::fs::write(intraday.join(format!("{DAY}.json")), "{").unwrap();
    let (status, body) = h.get("/api/heatmap/leading-sectors").await;
    assert_eq!((status, &body["intraday"]), (200, &Value::Null), "장중 자료가 깨져도 저녁 분석은 보인다: {body}");
}

fn stock_story(code: &str) -> Value {
    json!({
        "code": code, "name": "삼성전자", "date": "2026-11-09", "type": "숫자가 받쳐 주는 상승", "title": "이익이 늘었습니다", "lead": "3분기 이익이 늘었습니다.",
        "up": [{"title": "이익", "text": "이익이 늘었습니다.", "status": "확인됨", "sources": ["N1"]}], "down": [],
        "events": [{"date": "2026-11-02", "text": "실적을 냈습니다.", "direction": "none", "sources": ["N1"]}],
        "watch": [{"when": "1월", "title": "4분기 실적", "text": "이익을 봅니다.", "sources": []}], "breaks": ["이익이 줄 때"],
        "sources": [{"id": "N1", "kind": "article", "label": "이익 늘어", "date": "2026-11-02", "press": "가나일보", "article": {"date": "2026-11-02", "seq": "1", "pressCode": "01", "categoryCode": "02"}}],
    })
}

#[tokio::test]
async fn a_stock_story_is_read_from_the_shared_database_and_a_broken_one_is_an_error() {
    let h = Harness::start();
    assert_eq!(h.get("/api/symbols/005930/story").await, (200, json!({"business": null, "story": null, "editions": [], "facts": []})));
    let mut written = stock_story("005930");
    written["model"] = json!("시험");
    publish_stories(h.shared(), &[written]);
    let editions = json!([{"date": "2026-11-09", "title": "이익이 늘었습니다"}]);
    let mut without_scenes = stock_story("005930");
    without_scenes["why"] = Value::Null;
    for list in ["yearScenes", "fiveYearScenes", "questions"] {
        without_scenes[list] = json!([]);
    }
    assert_eq!(h.get("/api/symbols/005930/story").await, (200, json!({"business": null, "story": without_scenes, "editions": editions, "facts": []})));
    assert_eq!(h.get("/api/symbols/005930/story?date=2026-11-08").await, (200, json!({"business": null, "story": null, "editions": editions, "facts": []})));
    assert_eq!(h.get("/api/symbols/005930/story?date=20261109").await.0, 400);
    assert_eq!(h.get("/api/symbols/000660/story").await, (200, json!({"business": null, "story": null, "editions": [], "facts": []})));

    std::fs::write(h.shared().join("stock-stories/stories.db"), "{").unwrap();
    assert_eq!(h.get("/api/symbols/005930/story").await.0, 503);
    for refused in ["/api/symbols/IDX:001/story", "/api/symbols/..%2F005930/story"] {
        assert_eq!(h.get(refused).await.0, 400, "{refused}");
    }
}

#[tokio::test]
async fn market_briefs_are_read_by_day_and_a_broken_one_is_an_error() {
    let h = Harness::start();
    let nothing = json!({"date": null, "previous": null, "next": null, "briefs": []});
    assert_eq!(h.get("/api/market-briefs").await, (200, nothing));

    let (friday, monday) = (evening_brief("2026-11-06", "금요일"), evening_brief("2026-11-09", "월요일"));
    for brief in [&friday, &monday, &evening_brief("2026-11-10", "내일")] {
        publish_brief(h.shared(), brief);
    }
    std::fs::write(h.shared().join("market-briefs/20261109-16.next"), "{").unwrap();
    assert_eq!(h.get("/api/market-briefs").await, (200, json!({"date": "2026-11-09", "previous": "2026-11-06", "next": null, "briefs": [monday]})));
    assert_eq!(h.get("/api/market-briefs?date=2026-11-06").await, (200, json!({"date": "2026-11-06", "previous": null, "next": "2026-11-09", "briefs": [friday]})));
    assert_eq!(h.get("/api/market-briefs?date=2026-11-07").await, (200, json!({"date": "2026-11-07", "previous": "2026-11-06", "next": "2026-11-09", "briefs": []})));
    assert_eq!(h.get("/api/market-briefs?date=20261106").await.0, 400);

    std::fs::rename(h.shared().join("market-briefs/20261109-20.json"), h.shared().join("market-briefs/20261109-16.json")).unwrap();
    assert_eq!(h.get("/api/market-briefs").await.0, 503);
    std::fs::write(h.shared().join("market-briefs/20261109-16.json"), "{").unwrap();
    assert_eq!(h.get("/api/market-briefs").await.0, 503);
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
async fn shared_heatmap_boards_answer_without_an_account_while_the_personal_board_requires_sign_in() {
    let dir = work_dir();
    write_symbols(dir.path());
    let reads = Reads::new(&config(dir.path()), clock()).unwrap();
    reads.refresh(dir.path()).await;
    let app = reads.router(Some(Arc::new(Themes(json!({"revision": 1, "themes": [{"id": "t1", "name": "개인", "symbols": ["005930"]}]})))));
    let kiwoom = app.clone().oneshot(Request::get("/api/heatmap/board?source=kiwoom").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(kiwoom.status(), 200);
    let kiwoom_body: Value = serde_json::from_slice(&to_bytes(kiwoom.into_body(), 1 << 20).await.unwrap()).unwrap();
    assert_eq!(kiwoom_body["source"], "kiwoom", "{kiwoom_body}");

    let recommended = app.clone().oneshot(Request::get("/api/heatmap/board?source=recommended").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(recommended.status(), 200);
    let board: Value = serde_json::from_slice(&to_bytes(recommended.into_body(), 1 << 20).await.unwrap()).unwrap();
    assert_eq!((&board["source"], &board["revision"], &board["themes"][0]["name"], board["themes"].as_array().map(Vec::len)), (&json!("recommended"), &json!(7), &json!("추천"), Some(1)), "{board}");

    for path in ["/api/heatmap/board", "/api/heatmap/board?source=mine"] {
        let response = app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), 401, "{path}");
        let body: Value = serde_json::from_slice(&to_bytes(response.into_body(), 1 << 20).await.unwrap()).unwrap();
        assert_eq!(body["error"]["code"], "signed_out", "{path}: {body}");
    }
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
    let live_body = json!({"screen": screen, "known": null});
    let live = h.send(Request::post("/api/screener/live").header("content-type", "application/json").body(Body::from(live_body.to_string())).unwrap()).await;
    assert_eq!((live.0, live.1["error"]["code"].as_str()), (404, Some("not_prepared")), "빈 저장소는 live도 준비 전이다: {:?}", live.1);
    let oversized_live = Request::post("/api/screener/live").body(Body::from(" ".repeat(shared_reads::SCREEN_BODY_LIMIT + 1))).unwrap();
    assert_eq!(h.send(oversized_live).await.1["error"]["code"], "payload_too_large");
    let history_body = json!({"screen": screen, "from": "2026-01-02", "to": "2026-01-10"});
    let history = h.send(Request::post("/api/screener/history").header("content-type", "application/json").body(Body::from(history_body.to_string())).unwrap()).await;
    assert_eq!((history.0, history.1["error"]["code"].as_str()), (409, Some("screener_not_ready")), "빈 저장소는 history도 준비 전이다: {:?}", history.1);
    let history_bad_range = json!({"screen": screen, "from": "2026-01-10", "to": "2026-01-02"});
    let bad_range = h.send(Request::post("/api/screener/history").header("content-type", "application/json").body(Body::from(history_bad_range.to_string())).unwrap()).await;
    assert_eq!(bad_range.0, 400, "{:?}", bad_range.1);
    let oversized_history = Request::post("/api/screener/history").body(Body::from(" ".repeat(shared_reads::SCREEN_BODY_LIMIT + 1))).unwrap();
    assert_eq!(h.send(oversized_history).await.1["error"]["code"], "payload_too_large");
}

struct UnreadableDocuments;

impl AccountDocuments for UnreadableDocuments {
    fn heatmap_themes(&self, _: AccountId) -> DocumentFuture<'_> {
        Box::pin(async move { Err("문서 저장소 연결 끊김".to_string()) })
    }

    fn recommended_themes(&self) -> DocumentFuture<'_> {
        Box::pin(async move { Err("문서 저장소 연결 끊김".to_string()) })
    }

    fn custom_indicator<'a>(&'a self, _: AccountId, _: &'a str) -> DocumentFuture<'a> {
        Box::pin(async move { Err("문서 저장소 연결 끊김".to_string()) })
    }
}

#[tokio::test]
async fn a_failing_document_store_is_a_server_error_and_not_a_missing_indicator() {
    let h = Harness::with(|dir| ReadsConfig { screener_db: Some(screener_copy(dir)), ..config(dir) }, Some(Arc::new(UnreadableDocuments)));
    let screen = json!({"id": "S1", "name": "내 지표", "markets": [], "exclude": [], "conditions": [{"kind": "custom_indicator", "period": "D", "recentBars": 1, "indicatorId": "mine", "output": {"from": "variable", "name": "signal"}, "test": {"kind": "holds"}}]});
    let requests = [("/api/screener/run", screen.clone()), ("/api/backtest/from-screen", screen.clone()), ("/api/screener/live", json!({"screen": screen, "known": null}))];
    for (path, body) in requests {
        let answer = h.send(Request::post(path).header("content-type", "application/json").body(Body::from(body.to_string())).unwrap()).await;
        assert_eq!((answer.0, answer.1["error"]["code"].as_str(), answer.1["error"]["message"].as_str()), (500, Some("internal"), Some("내 지표를 읽지 못했습니다. 잠시 뒤 다시 시도하세요")), "{path}: {}", answer.1);
    }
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


struct FakeBroker {
    calls: std::sync::Mutex<Vec<(domain::Period, String, Option<String>)>>,
    rows: Vec<(domain::Period, KstTime, u64)>,
    page_size: usize,
    auth_broken: std::sync::atomic::AtomicBool,
    program_empty: std::sync::atomic::AtomicBool,
    upstream_down: std::sync::atomic::AtomicBool,
}

impl FakeBroker {
    fn with(rows: Vec<(domain::Period, KstTime, u64)>) -> Arc<FakeBroker> {
        FakeBroker::paged(rows, usize::MAX)
    }

    fn paged(rows: Vec<(domain::Period, KstTime, u64)>, page_size: usize) -> Arc<FakeBroker> {
        Arc::new(FakeBroker { calls: std::sync::Mutex::new(Vec::new()), rows, page_size, auth_broken: std::sync::atomic::AtomicBool::new(false), program_empty: std::sync::atomic::AtomicBool::new(false), upstream_down: std::sync::atomic::AtomicBool::new(false) })
    }

    fn calls(&self) -> Vec<(domain::Period, String, Option<String>)> {
        self.calls.lock().unwrap().clone()
    }
}

fn refused<T: Send + 'static>() -> futures::future::BoxFuture<'static, Result<T, broker_io::market_source::SourceError>> {
    Box::pin(async { Err(broker_io::market_source::SourceError::UnknownSymbol) })
}

fn won(price: u64) -> domain::Price {
    domain::Price::from_centi(price * 100).unwrap()
}

impl broker_io::market_source::MarketSource for FakeBroker {
    fn features(&self) -> broker_io::market_source::MarketFeatures {
        broker_io::market_source::MarketFeatures::ALL
    }

    fn outage(&self) -> Option<broker_io::market_source::SourceError> {
        None
    }

    fn list_outage(&self) -> Option<broker_io::market_source::SourceError> {
        None
    }

    fn until_outage(&self) -> futures::future::BoxFuture<'_, broker_io::market_source::SourceError> {
        Box::pin(std::future::pending())
    }

    fn until_list_outage(&self) -> futures::future::BoxFuture<'_, broker_io::market_source::SourceError> {
        Box::pin(std::future::pending())
    }

    fn directory(&self, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::Directory, broker_io::market_source::SourceError>> {
        refused()
    }

    fn fundamentals(&self, code: domain::StockCode, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::StockFundamentals>, broker_io::market_source::SourceError>> {
        self.calls.lock().unwrap().push((domain::Period::Day, format!("fundamentals {}", code.as_str()), None));
        let fundamentals = broker_io::market_source::StockFundamentals {
            market_cap_won: Some(400_000_000_000_000),
            listed_shares: Some(5_969_782_550),
            floating_shares: None,
            floating_pct: None,
            per: None,
            pbr: None,
            roe_pct: None,
            eps_won: None,
            bps_won: None,
            foreign_exhaustion_pct: None,
            credit_rate: None,
            high_250_won: None,
            low_250_won: None,
            upper_limit_won: Some(91_000),
            lower_limit_won: Some(49_000),
        };
        Box::pin(async move { Ok(Some(fundamentals)) })
    }

    fn quotes(&self, rows: Vec<(domain::StockCode, domain::Venue)>, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::QuoteRow>, broker_io::market_source::SourceError>> {
        self.calls.lock().unwrap().push((domain::Period::Day, format!("quotes {}", rows.iter().map(|(code, _)| code.as_str().to_owned()).collect::<Vec<_>>().join(",")), None));
        let at = clock().now();
        let quotes = rows.into_iter().map(|(code, venue)| broker_io::market_source::QuoteRow { code, venue, price_centi: 9_900_000, base_centi: 10_000_000, open_centi: None, high_centi: None, low_centi: None, volume: domain::Volume(3), traded_million_won: None, at }).collect();
        Box::pin(async move { Ok(quotes) })
    }

    fn day_summary(&self, code: domain::StockCode, venue: domain::Venue, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::DaySummary, broker_io::market_source::SourceError>> {
        self.calls.lock().unwrap().push((domain::Period::Day, format!("day-summary {} {venue:?}", code.as_str()), None));
        if self.auth_broken.load(std::sync::atomic::Ordering::SeqCst) {
            let failure = broker_io::market_source::SourceFailure::new(browser_contract::ApiErrorCode::KiwoomAuthFailed, browser_contract::ApiErrorReason::NotConnected, "운영자 앱키 설정 진단: 토큰 발급 거절").requiring_manual_action();
            return Box::pin(async move { Err(broker_io::market_source::SourceError::Failed(failure)) });
        }
        Box::pin(async { Ok(broker_io::market_source::DaySummary { price_won: Some(71000), base_won: Some(70000), open_won: Some(70500), high_won: Some(71500), low_won: Some(70100), volume: Some(1234), trade_value_won: Some(87_000_000), at: None }) })
    }

    fn regular_close(&self, code: domain::StockCode, base: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::RegularClose>, broker_io::market_source::SourceError>> {
        self.calls.lock().unwrap().push((domain::Period::Day, format!("krx-close {} {base}", code.as_str()), None));
        if self.auth_broken.load(std::sync::atomic::Ordering::SeqCst) {
            let failure = broker_io::market_source::SourceFailure::new(browser_contract::ApiErrorCode::KiwoomAuthFailed, browser_contract::ApiErrorReason::NotConnected, "운영자 앱키 설정 진단: 토큰 발급 거절").requiring_manual_action();
            return Box::pin(async move { Err(broker_io::market_source::SourceError::Failed(failure)) });
        }
        let row = (code.as_str() == "005930").then_some(broker_io::market_source::RegularClose { day: base, close_won: 171_700 });
        Box::pin(async move { Ok(row) })
    }

    fn chart_page(&self, key: domain::SeriesKey, base: KstDate, cursor: Option<broker_io::market_source::Cursor>, _: broker_io::market_source::Priority, _: broker_io::market_source::MergeScope) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::ChartPage, broker_io::market_source::SourceError>> {
        let given: usize = cursor.as_ref().map_or(0, |cursor| cursor.as_str().parse().unwrap());
        self.calls.lock().unwrap().push((key.period, base.to_string(), cursor.map(|cursor| cursor.as_str().to_owned())));
        if self.upstream_down.load(std::sync::atomic::Ordering::SeqCst) {
            let failure = broker_io::market_source::SourceFailure::new(browser_contract::ApiErrorCode::KiwoomUnavailable, browser_contract::ApiErrorReason::UpstreamMaintenance, "운영자 진단: 상류 응답 없음").retrying_at(Some(clock().now().plus_secs(60)));
            return Box::pin(async move { Err(broker_io::market_source::SourceError::Failed(failure)) });
        }
        let all: Vec<broker_io::market_source::PeriodBar> = self.rows.iter().filter(|(period, _, _)| *period == key.period).map(|(period, at, price)| broker_io::market_source::PeriodBar {
            bucket: period.bucket(*at),
            ohlcv: domain::Ohlcv::try_new(won(*price), won(*price), won(*price), won(*price), domain::Volume(7)).unwrap(),
        }).collect();
        let end = all.len().saturating_sub(given);
        let start = end.saturating_sub(self.page_size);
        let next = (start > 0).then(|| broker_io::market_source::Cursor::new((given + end - start).to_string()));
        let bars = all[start..end].to_vec();
        Box::pin(async move { Ok(broker_io::market_source::ChartPage { bars, next }) })
    }

    fn order_book(&self, code: domain::StockCode, venue: domain::Venue, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::OrderBookSnapshot, broker_io::market_source::SourceError>> {
        self.calls.lock().unwrap().push((domain::Period::Day, format!("order-book {} {venue:?}", code.as_str()), None));
        if self.auth_broken.load(std::sync::atomic::Ordering::SeqCst) {
            let failure = broker_io::market_source::SourceFailure::new(browser_contract::ApiErrorCode::Internal, browser_contract::ApiErrorReason::NotConnected, "운영자 진단: 키움 프로토콜이 멈춰 수동 조치가 필요합니다").requiring_manual_action();
            return Box::pin(async move { Err(broker_io::market_source::SourceError::Failed(failure)) });
        }
        Box::pin(async { Ok(broker_io::market_source::OrderBookSnapshot { asks: Vec::new(), bids: Vec::new(), total_ask_quantity: 11, total_bid_quantity: 22, after_hours_ask_quantity: None, after_hours_bid_quantity: None, book_time: Some("100000".into()), expected: None }) })
    }

    fn trades_page(&self, code: domain::StockCode, _: domain::Venue, cursor: Option<broker_io::market_source::Cursor>, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::TapePage<browser_contract::TradePrint>, broker_io::market_source::SourceError>> {
        let page: u32 = cursor.as_ref().map_or(0, |cursor| cursor.as_str().parse().unwrap());
        self.calls.lock().unwrap().push((domain::Period::Day, format!("trades {} {page}", code.as_str()), None));
        let row = browser_contract::TradePrint { time: format!("09:{:02}:00", 59 - page), price: 71_000, quantity: 5, exchange: None, strength: None, unsided: false };
        Box::pin(async move { Ok(broker_io::market_source::TapePage { rows: vec![row], skipped: 0, next: Some(broker_io::market_source::Cursor::new((page + 1).to_string())) }) })
    }

    fn program_trades_page(&self, code: domain::StockCode, _: KstDate, cursor: Option<broker_io::market_source::Cursor>, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::TapePage<browser_contract::ProgramTradePoint>, broker_io::market_source::SourceError>> {
        let page: u32 = cursor.as_ref().map_or(0, |cursor| cursor.as_str().parse().unwrap());
        self.calls.lock().unwrap().push((domain::Period::Day, format!("program {} {page}", code.as_str()), None));
        if self.auth_broken.load(std::sync::atomic::Ordering::SeqCst) {
            let failure = broker_io::market_source::SourceFailure::new(browser_contract::ApiErrorCode::KiwoomAuthFailed, browser_contract::ApiErrorReason::NotConnected, "운영자 앱키 설정 진단: 토큰 발급 거절").requiring_manual_action();
            return Box::pin(async move { Err(broker_io::market_source::SourceError::Failed(failure)) });
        }
        if self.program_empty.load(std::sync::atomic::Ordering::SeqCst) {
            return Box::pin(async { Ok(broker_io::market_source::TapePage { rows: Vec::new(), skipped: 0, next: None }) });
        }
        let point = browser_contract::ProgramTradePoint { time: format!("09:{:02}:00", 59 - page), price: Some(71_000), buy_quantity: 3, sell_quantity: 1, net_quantity: 2, buy_amount: 300, sell_amount: 100, net_amount: 200 };
        Box::pin(async move { Ok(broker_io::market_source::TapePage { rows: vec![point], skipped: 0, next: Some(broker_io::market_source::Cursor::new((page + 1).to_string())) }) })
    }
}

fn at(day: &str, hour: u32, minute: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::parse_yyyymmdd(day).unwrap(), TimeOfDay::hms(hour, minute, 0).unwrap())
}

fn collected(minute: u16, open: f64, high: f64, low: f64, close: f64, volume: i64) -> Value {
    json!({"symbol": "005930", "instrument": "stock", "venue": "combined", "minute": minute, "open": open, "high": high, "low": low, "close": close, "volume": volume, "value": 0, "trades": 1, "firstSec": 0, "lastSec": 59})
}

fn collected_index(symbol: &str, minute: u16, open: f64, high: f64, low: f64, close: f64, volume: i64) -> Value {
    json!({"symbol": symbol, "instrument": "index", "minute": minute, "open": open, "high": high, "low": low, "close": close, "volume": volume, "value": 0, "trades": 1, "firstSec": 0, "lastSec": 59})
}

fn write_minutes(dir: &Path, lines: &[Value]) {
    let path = shared_data::minute_path(dir, DAY, "collect-01");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut text = serde_json::to_string(&header(DataKind::Minute)).unwrap();
    text.push('\n');
    for line in lines {
        text.push_str(&line.to_string());
        text.push('\n');
    }
    std::fs::write(path, text).unwrap();
}

fn with_broker(broker: Arc<FakeBroker>) -> Harness {
    let dir = work_dir();
    let reads = Reads::with_market(&config(dir.path()), clock(), Some(server::shared_reads::OperatorMarket::Source(broker))).unwrap();
    let app = reads.router(None);
    Harness { reads, app, dir }
}

fn closes(page: &Value) -> Vec<(i64, f64)> {
    page["bars"].as_array().unwrap().iter().map(|bar| (bar["t"].as_i64().unwrap(), bar["c"].as_f64().unwrap())).collect()
}

#[tokio::test]
async fn todays_minutes_come_from_the_collector_and_only_older_bars_reach_the_broker() {
    let broker = FakeBroker::with(vec![(domain::Period::M1, at("20261106", 15, 29), 600), (domain::Period::M1, at(DAY, 9, 58), 1)]);
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected(540, 690.0, 700.0, 680.0, 695.0, 9), collected(597, 700.0, 710.0, 690.0, 705.0, 3), collected(598, 705.0, 720.0, 700.0, 715.0, 4), collected(599, 715.0, 716.0, 701.0, 702.0, 5)]);
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=005930&period=1m&limit=2").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at(DAY, 9, 57).unix(), 705.0), (at(DAY, 9, 58).unix(), 715.0)]);
    assert_eq!(page["current"]["c"], 702.0);
    assert!(broker.calls().is_empty(), "{:?}", broker.calls());
    let (status, page) = h.get("/api/bars?symbol=005930&period=1m&limit=10").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at("20261106", 15, 29).unix(), 600.0), (at(DAY, 9, 0).unix(), 695.0), (at(DAY, 9, 57).unix(), 705.0), (at(DAY, 9, 58).unix(), 715.0)]);
    assert_eq!(page["current"]["t"], at(DAY, 9, 59).unix());
    assert_eq!(broker.calls(), vec![(domain::Period::M1, KstDate::parse_yyyymmdd(DAY).unwrap().to_string(), None)]);
    assert_eq!(page["nextBefore"], Value::Null);
}

#[tokio::test]
async fn collected_minutes_fold_into_longer_minute_bars() {
    let h = with_broker(FakeBroker::with(Vec::new()));
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected(540, 690.0, 700.0, 680.0, 695.0, 9), collected(595, 700.0, 710.0, 690.0, 705.0, 3), collected(597, 705.0, 720.0, 700.0, 715.0, 4), collected(599, 715.0, 716.0, 689.0, 702.0, 5)]);
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=005930&period=5m&limit=1").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["current"], json!({"t": at(DAY, 9, 55).unix(), "o": 700.0, "h": 720.0, "l": 689.0, "c": 702.0, "v": 12}));
}

#[tokio::test]
async fn a_broken_collected_minute_sends_the_whole_day_to_the_broker() {
    let broker = FakeBroker::with(vec![(domain::Period::M1, at(DAY, 9, 58), 1)]);
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected(540, 690.0, 700.0, 680.0, 695.0, 9), collected(597, 700.0, 710.0, 690.0, 705.0, 3), collected(598, 705.0, 690.0, 700.0, 715.0, 4)]);
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=005930&period=1m&limit=1").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at(DAY, 9, 58).unix(), 1.0)]);
}

#[tokio::test]
async fn day_bars_other_venues_and_past_jumps_read_the_broker() {
    let broker = FakeBroker::with(vec![(domain::Period::Day, at("20261105", 0, 0), 500), (domain::Period::Day, at("20261106", 0, 0), 510), (domain::Period::M1, at("20261106", 15, 29), 600), (domain::Period::M1, at(DAY, 9, 58), 3)]);
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected(598, 705.0, 720.0, 700.0, 715.0, 4)]);
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=005930&period=D").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at("20261105", 0, 0).unix(), 500.0), (at("20261106", 0, 0).unix(), 510.0)]);
    let (status, page) = h.get("/api/bars?symbol=005930&period=1m&venue=krx&limit=1").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at(DAY, 9, 58).unix(), 3.0)]);
    let (status, page) = h.get("/api/bars/jump?symbol=005930&period=1m&date=2026-11-06").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["date"], "2026-11-06");
    assert!(closes(&page).contains(&(at("20261106", 15, 29).unix(), 600.0)), "{page}");
    assert!(broker.calls().iter().all(|(_, _, cursor)| cursor.is_none()), "{:?}", broker.calls());
    assert_eq!(h.get("/api/bars?symbol=005930&period=X").await.1["error"]["code"], "bad_request");
}

#[tokio::test]
async fn collected_minutes_that_start_after_the_open_leave_today_to_the_broker() {
    let broker = FakeBroker::with(vec![(domain::Period::M1, at(DAY, 9, 0), 2), (domain::Period::M1, at(DAY, 9, 58), 1)]);
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected(541, 700.0, 710.0, 690.0, 705.0, 3), collected(598, 705.0, 720.0, 700.0, 715.0, 4)]);
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=005930&period=1m&limit=2").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at(DAY, 9, 0).unix(), 2.0), (at(DAY, 9, 58).unix(), 1.0)]);
}

#[tokio::test]
async fn reaching_before_today_follows_broker_pages_that_hold_only_today() {
    let rows = vec![(domain::Period::M1, at("20261106", 15, 28), 598), (domain::Period::M1, at("20261106", 15, 29), 599), (domain::Period::M1, at(DAY, 9, 0), 1), (domain::Period::M1, at(DAY, 9, 1), 2), (domain::Period::M1, at(DAY, 9, 2), 3), (domain::Period::M1, at(DAY, 9, 3), 4)];
    let broker = FakeBroker::paged(rows, 2);
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected(540, 690.0, 700.0, 680.0, 695.0, 9), collected(541, 700.0, 710.0, 690.0, 705.0, 3)]);
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=005930&period=1m&limit=4").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at("20261106", 15, 28).unix(), 598.0), (at("20261106", 15, 29).unix(), 599.0), (at(DAY, 9, 0).unix(), 695.0), (at(DAY, 9, 1).unix(), 705.0)]);
    assert_eq!(broker.calls().iter().map(|(_, _, cursor)| cursor.clone()).collect::<Vec<_>>(), vec![None, Some("2".to_owned()), Some("4".to_owned())]);
}

#[tokio::test]
async fn kospi200_symbol_is_served_from_the_collector_dictionary() {
    let h = Harness::start();
    write_symbols(h.shared());
    h.refresh().await;
    let (status, info) = h.get("/api/symbols/IDX:201").await;
    assert_eq!(status, 200, "{info}");
    assert_eq!(info["code"], "IDX:201");
    assert_eq!(info["name"], "코스피200");
    assert_eq!(info["kind"], "index");
    assert_eq!(info["market"], "kospi");
}

#[tokio::test]
async fn todays_index_minutes_come_from_the_collector_fold_and_stitch_older_broker_bars() {
    let broker = FakeBroker::with(vec![(domain::Period::M1, at("20261106", 15, 29), 680), (domain::Period::M1, at(DAY, 9, 58), 1)]);
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[
        collected_index("201", 540, 681.0, 682.0, 680.5, 681.25, 10),
        collected_index("201", 595, 682.0, 683.0, 681.5, 682.5, 3),
        collected_index("201", 597, 682.5, 684.5, 682.0, 683.1, 4),
        collected_index("201", 598, 683.1, 684.2, 682.8, 684.0, 5),
        collected_index("201", 599, 684.0, 684.1, 681.2, 683.75, 6),
    ]);
    h.refresh().await;

    let (status, page) = h.get("/api/bars?symbol=IDX:201&period=1m&limit=2").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at(DAY, 9, 57).unix(), 683.1), (at(DAY, 9, 58).unix(), 684.0)]);
    assert_eq!(page["current"]["c"], 683.75);
    assert!(broker.calls().is_empty(), "{:?}", broker.calls());

    let (status, folded) = h.get("/api/bars?symbol=IDX:201&period=5m&limit=1").await;
    assert_eq!(status, 200, "{folded}");
    assert_eq!(folded["current"], json!({"t": at(DAY, 9, 55).unix(), "o": 682.0, "h": 684.5, "l": 681.2, "c": 683.75, "v": 18}));
    assert!(broker.calls().is_empty(), "{:?}", broker.calls());

    let (status, stitched) = h.get("/api/bars?symbol=IDX:201&period=1m&limit=10").await;
    assert_eq!(status, 200, "{stitched}");
    assert_eq!(closes(&stitched), vec![
        (at("20261106", 15, 29).unix(), 680.0),
        (at(DAY, 9, 0).unix(), 681.25),
        (at(DAY, 9, 55).unix(), 682.5),
        (at(DAY, 9, 57).unix(), 683.1),
        (at(DAY, 9, 58).unix(), 684.0),
    ]);
    assert_eq!(stitched["current"]["t"], at(DAY, 9, 59).unix());
    assert_eq!(broker.calls(), vec![(domain::Period::M1, KstDate::parse_yyyymmdd(DAY).unwrap().to_string(), None)]);
    assert_eq!(stitched["nextBefore"], Value::Null);
}

#[tokio::test]
async fn index_minutes_fall_back_to_the_broker_when_incomplete_broken_missing_daily_or_past() {
    let after_open_broker = FakeBroker::with(vec![(domain::Period::M1, at(DAY, 9, 0), 679), (domain::Period::M1, at(DAY, 9, 58), 681)]);
    let h = with_broker(after_open_broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected_index("201", 541, 681.0, 682.0, 680.5, 681.5, 3), collected_index("201", 598, 681.5, 683.0, 681.0, 682.5, 4)]);
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=IDX:201&period=1m&limit=2").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at(DAY, 9, 0).unix(), 679.0), (at(DAY, 9, 58).unix(), 681.0)]);
    assert_eq!(after_open_broker.calls().len(), 1);

    let broken_broker = FakeBroker::with(vec![(domain::Period::M1, at(DAY, 9, 58), 685)]);
    let h = with_broker(broken_broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected_index("201", 540, 681.0, 682.0, 680.5, 681.5, 3), collected_index("201", 598, 682.0, 680.0, 681.0, 681.5, 4)]);
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=IDX:201&period=1m&limit=1").await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(closes(&page), vec![(at(DAY, 9, 58).unix(), 685.0)]);
    assert_eq!(broken_broker.calls().len(), 1);

    let fallback_broker = FakeBroker::with(vec![
        (domain::Period::Day, at("20261105", 0, 0), 675),
        (domain::Period::Day, at("20261106", 0, 0), 682),
        (domain::Period::M1, at("20261106", 15, 29), 682),
        (domain::Period::M1, at(DAY, 9, 58), 686),
    ]);
    let h = with_broker(fallback_broker.clone());
    write_symbols(h.shared());
    write_minutes(h.shared(), &[collected_index("001", 540, 2500.0, 2510.0, 2495.0, 2505.0, 10), collected(540, 690.0, 700.0, 680.0, 695.0, 9)]);
    h.refresh().await;

    let (status, missing_page) = h.get("/api/bars?symbol=IDX:201&period=1m&limit=1").await;
    assert_eq!(status, 200, "{missing_page}");
    assert_eq!(closes(&missing_page), vec![(at(DAY, 9, 58).unix(), 686.0)]);

    let (status, daily_page) = h.get("/api/bars?symbol=IDX:201&period=D").await;
    assert_eq!(status, 200, "{daily_page}");
    assert_eq!(closes(&daily_page), vec![(at("20261105", 0, 0).unix(), 675.0), (at("20261106", 0, 0).unix(), 682.0)]);

    let (status, jump_page) = h.get("/api/bars/jump?symbol=IDX:201&period=1m&date=2026-11-06").await;
    assert_eq!(status, 200, "{jump_page}");
    assert_eq!(jump_page["date"], "2026-11-06");
    assert!(closes(&jump_page).contains(&(at("20261106", 15, 29).unix(), 682.0)), "{jump_page}");
    assert_eq!(fallback_broker.calls().len(), 3);
    assert!(fallback_broker.calls().iter().all(|(_, _, cursor)| cursor.is_none()), "{:?}", fallback_broker.calls());
}

#[tokio::test]
async fn symbol_reads_go_to_the_operator_source_and_quotes_prefer_the_snapshot() {
    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    let now = clock().now().unix();
    let body = shared_data::SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![snapshot_row("005930", 71000, 70000)], indices: Vec::new() };
    let fresh = Header::new(DataKind::SnapshotCombined, KstDate::parse_yyyymmdd(DAY).unwrap(), now, now, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotCombined, DAY, "json"), fresh, body).unwrap();
    h.refresh().await;
    let (status, quotes) = h.get("/api/quotes?symbols=005930").await;
    assert_eq!(status, 200, "{quotes}");
    assert_eq!(quotes[0]["symbol"], "005930");
    assert!(broker.calls().is_empty(), "{:?}", broker.calls());
    let (status, summary) = h.get("/api/symbols/005930/day-summary").await;
    assert_eq!(status, 200, "{summary}");
    assert_eq!(summary["price"], 71000.0);
    let (status, book) = h.get("/api/symbols/005930/order-book?venue=krx").await;
    assert_eq!(status, 200, "{book}");
    assert_eq!((book["totalAskQuantity"].as_u64(), book["totalBidQuantity"].as_u64()), (Some(11), Some(22)));
    assert_eq!(broker.calls().into_iter().map(|(_, what, _)| what).collect::<Vec<_>>(), vec!["order-book 005930 Krx".to_owned()], "당일 요약도 오늘 스냅샷이 있으면 키움에 묻지 않는다");
    assert_eq!(h.get("/api/symbols/999999/order-book").await.1["error"]["code"], "unknown_symbol");
    assert_eq!(h.get("/api/symbols/0001/fundamentals").await.1["error"]["code"], "bad_request");
    let (status, fundamentals) = h.get("/api/symbols/005930/fundamentals").await;
    assert_eq!(status, 200, "{fundamentals}");
    assert_eq!(fundamentals["upperLimit"], 91000);
    let (status, quotes) = h.get("/api/quotes?symbols=005930,000660").await;
    assert_eq!(status, 200, "{quotes}");
    assert_eq!(quotes.as_array().unwrap().iter().map(|quote| quote["symbol"].as_str().unwrap().to_owned()).collect::<Vec<_>>(), vec!["005930".to_owned(), "000660".to_owned()]);
    assert!(broker.calls().iter().any(|(_, what, _)| what == "quotes 000660"), "{:?}", broker.calls());
}

#[tokio::test]
async fn shared_trades_walk_at_most_a_few_pages_and_repeat_from_a_short_cache() {
    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    h.refresh().await;
    let trade_calls = |broker: &FakeBroker| broker.calls().into_iter().filter(|(_, what, _)| what.starts_with("trades")).count();
    let (status, tape) = h.get("/api/symbols/005930/trades?pages=30").await;
    assert_eq!(status, 200, "{tape}");
    assert_eq!(tape["trades"].as_array().map(Vec::len), Some(server::shared_reads::SHARED_TRADE_PAGES));
    assert_eq!(trade_calls(&broker), server::shared_reads::SHARED_TRADE_PAGES);
    assert_eq!(h.get("/api/symbols/005930/trades?pages=30").await.1, tape);
    assert_eq!(trade_calls(&broker), server::shared_reads::SHARED_TRADE_PAGES);
    assert_eq!(h.get("/api/symbols/005930/trades?pages=1").await.1["trades"].as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn symbol_reads_answer_not_prepared_at_once_before_the_collector_dictionary() {
    let h = with_broker(FakeBroker::with(Vec::new()));
    h.refresh().await;
    let started = std::time::Instant::now();
    for path in ["/api/symbols/005930/order-book", "/api/symbols/005930/trades", "/api/symbols/005930/fundamentals"] {
        assert!(not_prepared(&h.get(path).await), "{path}");
    }
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn kiwoom_themes_need_the_operator_kiwoom_key_and_quote_minutes_read_the_shared_folder() {
    let h = with_broker(FakeBroker::with(Vec::new()));
    write_symbols(h.shared());
    h.refresh().await;
    assert!(not_prepared(&h.get("/api/kiwoom-themes").await));
    for bad in ["bad!!", "1234567", "100?days=999", "100?periodDays=999", "100?days=5&periodDays=20"] {
        assert_eq!(h.get(&format!("/api/kiwoom-themes/{bad}")).await.1["error"]["code"], "bad_request", "{bad}");
    }
    assert!(not_prepared(&h.get("/api/kiwoom-themes/100").await));
    shared_data::write_closed_quotes(&shared_data::closed_day_dir(h.shared(), "20261106"), "20261106", "005930", &shared_data::ClosedQuotes { minutes: Vec::new(), gaps: Vec::new() }).unwrap();
    let (status, totals) = h.get("/api/symbols/005930/quote-totals?period=1m&from=2026-11-09&to=2026-11-09").await;
    assert_eq!(status, 200, "{totals}");
    assert_eq!(totals["available"], true);
    let (status, depth) = h.get("/api/symbols/005930/quote-depth?period=1m&from=2026-11-09&to=2026-11-09").await;
    assert_eq!(status, 200, "{depth}");
    assert_eq!(depth["points"], json!([]));
    assert_eq!(totals["days"][0]["state"], "none", "{totals}");
    let (status, closed) = h.get("/api/symbols/005930/quote-totals?period=1m&from=2026-11-06&to=2026-11-06").await;
    assert_eq!(status, 200, "{closed}");
    assert_eq!(closed["days"][0]["state"], "closed", "{closed}");
}

const ONE_DAY_SECS: i64 = 24 * 60 * 60;

fn overview_harness() -> (Harness, Clock) {
    let dir = work_dir();
    let moving = clock();
    let reads = Reads::new(&config(dir.path()), moving.clone()).unwrap();
    let app = reads.router(None);
    (Harness { reads, app, dir }, moving)
}

fn files_under(dir: &Path) -> Vec<std::path::PathBuf> {
    let mut found = Vec::new();
    let mut pending = vec![dir.to_owned()];
    while let Some(folder) = pending.pop() {
        for entry in std::fs::read_dir(&folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else {
                found.push(path);
            }
        }
    }
    found.sort();
    found
}

fn venue_row(code: &str, traded_million_won: u64) -> shared_data::SnapshotRow {
    shared_data::SnapshotRow { traded_million_won, ..snapshot_row(code, 71_000, 70_000) }
}

fn write_venue_snapshot(dir: &Path, kind: DataKind, rows: Vec<shared_data::SnapshotRow>) {
    let body = shared_data::SnapshotBody { closing: false, requested: u32::try_from(rows.len()).unwrap(), missing: 0, stocks: rows, indices: Vec::new() };
    write_snapshot_at(data_path(dir, kind, DAY, "json"), header(kind), body).unwrap();
}

fn write_samples(dir: &Path) {
    let investors = server::market_overview::Sample { at: at(DAY, 9, 58).unix(), received_at: RECEIVED_AT, market: browser_contract::Market::Kospi, value: server::market_overview::SampleValue::Investors { individual_eok: -120, foreign_eok: 80, institution_eok: 40, institution_detail: None } };
    let program = server::market_overview::Sample { at: at(DAY, 9, 59).unix(), received_at: RECEIVED_AT + 60, market: browser_contract::Market::Kospi, value: server::market_overview::SampleValue::Program { arbitrage_million_won: None, non_arbitrage_million_won: None, total_million_won: 25_000 } };
    let folder = dir.join(shared_data::SAMPLES_FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    let lines: String = [investors, program].iter().map(|sample| format!("{}\n", serde_json::to_string(sample).unwrap())).collect();
    std::fs::write(folder.join(format!("{DAY}.jsonl")), lines).unwrap();
}

fn part_not_prepared(part: &Value) -> bool {
    part["status"] == "failed" && part["error"]["code"] == "not_prepared"
}

#[tokio::test]
async fn intraday_flow_comes_from_shared_samples_and_falls_back_to_the_in_memory_snapshot() {
    let (h, moving) = overview_harness();
    h.refresh().await;
    let (status, empty) = h.get("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(status, 200, "{empty}");
    assert_eq!((empty["points"].as_array().map(Vec::len), empty["day"].as_str(), empty.get("snapshotDay")), (Some(0), Some("2026-11-09"), None), "{empty}");
    assert_eq!(h.get("/api/market-overview/flow/intraday").await.0, 400);
    write_samples(h.shared());
    h.refresh().await;
    let inputs = files_under(h.shared());
    let (status, flow) = h.get("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(status, 200, "{flow}");
    assert_eq!(flow["points"], json!([{"at": at(DAY, 9, 58).unix(), "individualEok": -120, "foreignEok": 80, "institutionEok": 40, "programEok": null}, {"at": at(DAY, 9, 59).unix(), "individualEok": null, "foreignEok": null, "institutionEok": null, "programEok": 250.0}]), "{flow}");
    assert_eq!((flow["context"]["receivedAt"].as_i64(), flow["context"]["source"].as_str()), (Some(RECEIVED_AT + 60), Some("kiwoom")), "{flow}");
    assert_eq!(h.get("/api/market-overview/flow/intraday?market=kosdaq").await.1["points"], json!([]));
    moving.jump(ONE_DAY_SECS);
    let (status, reset) = h.get("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(status, 200, "{reset}");
    assert_eq!((reset.get("snapshotDay"), reset["day"].as_str(), reset["points"].clone()), (None, Some("2026-11-10"), json!([])), "{reset}");
    moving.jump(4 * ONE_DAY_SECS);
    let (status, kept) = h.get("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(status, 200, "{kept}");
    assert_eq!((kept["snapshotDay"].as_str(), kept["day"].as_str()), (Some("2026-11-09"), Some("2026-11-09")), "{kept}");
    assert_eq!(kept["points"], flow["points"]);
    assert_eq!(files_under(h.shared()), inputs, "공용 읽기는 스냅샷을 디스크에 쓰지 않는다");
}

#[tokio::test]
async fn derived_card_reads_the_venue_snapshots_and_keeps_the_last_share_in_memory() {
    let (h, moving) = overview_harness();
    h.refresh().await;
    let (status, before) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{before}");
    assert!(part_not_prepared(&before["histogram"]) && part_not_prepared(&before["venueShare"]), "{before}");
    assert!(before.get("attribution").is_none(), "{before}");
    write_symbols(h.shared());
    write_snapshot(h.shared(), vec![snapshot_row("005930", 71_000, 70_000), snapshot_row("000660", 99_000, 100_000)]);
    write_venue_snapshot(h.shared(), DataKind::SnapshotKrx, vec![venue_row("005930", 30_000), venue_row("000660", 50_000)]);
    write_venue_snapshot(h.shared(), DataKind::SnapshotNxt, vec![venue_row("005930", 20_000)]);
    h.refresh().await;
    let inputs = files_under(h.shared());
    let (status, card) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{card}");
    assert_eq!((card["scope"].as_str(), card["histogram"]["status"].as_str(), card["receivedAt"].as_i64()), (Some("all"), Some("ok"), Some(RECEIVED_AT)), "{card}");
    let share = &card["venueShare"];
    assert_eq!((share["status"].as_str(), share["value"]["krxTradeValueEok"].as_f64(), share["value"]["nxtTradeValueEok"].as_f64()), (Some("ok"), Some(800.0), Some(200.0)), "{card}");
    assert_eq!(share["value"].get("snapshotDay"), None, "{card}");
    assert_eq!(h.get("/api/market-overview/derived?scope=nyse").await.0, 400);
    moving.jump(ONE_DAY_SECS);
    let (status, next_day) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{next_day}");
    let kept = &next_day["venueShare"];
    assert_eq!((kept["status"].as_str(), kept["value"]["krxTradeValueEok"].as_f64(), kept["value"]["snapshotDay"].as_str()), (Some("ok"), Some(800.0), Some("2026-11-09")), "{next_day}");
    assert_eq!(files_under(h.shared()), inputs, "공용 읽기는 스냅샷을 디스크에 쓰지 않는다");
}

#[tokio::test]
async fn pro_card_omits_session_dna_and_needs_no_broker() {
    let (h, _moving) = overview_harness();
    h.refresh().await;
    let inputs = files_under(h.shared());
    let (status, before) = h.get("/api/market-overview/pro?scope=kospi").await;
    assert_eq!(status, 200, "{before}");
    assert_eq!(before["scope"].as_str(), Some("kospi"));
    assert!(before.get("sessionDna").is_none(), "{before}");
    for part in ["rrg", "brokerBook", "disclosures"] {
        assert!(part_not_prepared(&before[part]), "{part}: {before}");
    }
    assert_eq!(h.get("/api/market-overview/pro?scope=nyse").await.0, 400);
    assert_eq!(files_under(h.shared()), inputs, "공용 읽기는 스냅샷을 디스크에 쓰지 않는다");
}

#[tokio::test]
async fn shared_trades_refuse_bad_paging_and_ignore_unknown_parameters_for_the_cache() {
    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    h.refresh().await;
    for pages in ["abc", "-1", "999", "0"] {
        assert_eq!(h.get(&format!("/api/symbols/005930/trades?pages={pages}")).await.1["error"]["code"], "bad_request", "{pages}");
    }
    assert!(broker.calls().is_empty(), "{:?}", broker.calls());
    let tape = h.get("/api/symbols/005930/trades?nonce=1").await.1;
    let calls = broker.calls().len();
    for nonce in 2..6 {
        assert_eq!(h.get(&format!("/api/symbols/005930/trades?nonce={nonce}&pages=30")).await.1, tape);
    }
    assert_eq!(broker.calls().len(), calls);
}

#[tokio::test]
async fn shared_quotes_and_day_summary_skip_unlisted_symbols_and_wait_for_no_dictionary() {
    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    h.refresh().await;
    let started = std::time::Instant::now();
    assert!(not_prepared(&h.get("/api/quotes?symbols=005930,IDX:001").await));
    assert!(not_prepared(&h.get("/api/symbols/005930/day-summary").await));
    assert!(started.elapsed() < Duration::from_secs(5));
    write_symbols(h.shared());
    h.refresh().await;
    assert_eq!(h.get("/api/symbols/999999/day-summary").await.1["error"]["code"], "unknown_symbol");
    let (status, quotes) = h.get("/api/quotes?symbols=999999,005930").await;
    assert_eq!(status, 200, "{quotes}");
    assert_eq!(quotes.as_array().unwrap().iter().map(|quote| quote["symbol"].as_str().unwrap().to_owned()).collect::<Vec<_>>(), vec!["005930".to_owned()]);
    assert_eq!(broker.calls().into_iter().map(|(_, what, _)| what).collect::<Vec<_>>(), vec!["quotes 005930".to_owned()]);
}

#[tokio::test]
async fn operator_key_failures_reach_users_without_operator_details() {
    let broker = FakeBroker::with(Vec::new());
    broker.auth_broken.store(true, std::sync::atomic::Ordering::SeqCst);
    let h = with_broker(broker);
    write_symbols(h.shared());
    h.refresh().await;
    for path in ["/api/symbols/005930/day-summary", "/api/symbols/005930/order-book"] {
        let (status, body) = h.get(path).await;
        assert_eq!(status, 503, "{path}: {body}");
        assert_eq!(body["error"]["code"], "kiwoom_unavailable", "{path}");
        assert_eq!(body["error"]["manualActionRequired"], false, "{path}");
        assert_eq!(body["error"]["reason"], Value::Null, "{path}");
        assert_eq!(body["error"]["message"], server::http::SHARED_SOURCE_FAILURE, "{path}");
        let wait = body["error"]["retryAt"].as_i64().unwrap() - clock().now().unix();
        assert!((server::http::SHARED_RETRY_MIN_SECS..=server::http::SHARED_RETRY_SECS).contains(&wait), "{path}: {wait}");
    }
    let (status, unknown) = h.get("/api/symbols/999999/order-book").await;
    assert_eq!((status, unknown["error"]["code"].as_str(), unknown["error"]["manualActionRequired"].as_bool()), (404, Some("unknown_symbol"), Some(false)));
}

fn broker_flow_row(recv_s: i64, buy_qty: &str) -> shared_data::FlowRow {
    let values = (141..=180)
        .map(|fid| match fid {
            141 => Some("삼  성 ".to_owned()),
            146 => Some("030".to_owned()),
            151 => Some(" 키움증권".to_owned()),
            156 => Some("050".to_owned()),
            161 => Some("90".to_owned()),
            166 => Some("-5".to_owned()),
            171 => Some(buy_qty.to_owned()),
            176 => Some("+7".to_owned()),
            _ => None,
        })
        .collect();
    shared_data::FlowRow { recv_ms: recv_s * 1000 + 250, values }
}

fn write_broker_flow(dir: &Path, rows: &[shared_data::FlowRow]) {
    let path = shared_data::flow_path(dir, DAY, "0F", "005930", "collect-01");
    let fids: Vec<u32> = (141..=180).collect();
    shared_data::FlowWriter::open(&path, shared_data::FlowDescription::new("0F", "005930", DAY, "collect-01", &fids)).unwrap().append(rows).unwrap();
    let links = shared_data::flow_links_path(dir, DAY, "collect-01");
    std::fs::create_dir_all(links.parent().unwrap()).unwrap();
    std::fs::write(links, format!("{}\n{}\n", json!({"t": at(DAY, 8, 0).unix() * 1000, "event": "live"}), json!({"t": at(DAY, 9, 59).unix() * 1000, "event": "alive"}))).unwrap();
}

#[tokio::test]
async fn keyless_users_read_collected_brokers_from_the_shared_folder() {
    let h = Harness::start();
    write_symbols(h.shared());
    write_broker_flow(h.shared(), &[broker_flow_row(at(DAY, 9, 1).unix(), "100"), broker_flow_row(at(DAY, 9, 30).unix(), "200")]);
    h.refresh().await;
    let (status, day) = h.get(&format!("/api/symbols/005930/brokers?date={DAY}")).await;
    assert_eq!(status, 200, "{day}");
    assert_eq!((day["source"].as_str(), day["live"].as_bool()), (Some("flow"), Some(true)));
    assert_eq!(day["snapshots"].as_array().unwrap().iter().map(|snapshot| snapshot["buys"][0]["qty"].as_i64().unwrap()).collect::<Vec<_>>(), vec![100, 200]);
    let (status, days) = h.get("/api/symbols/005930/brokers/days").await;
    assert_eq!((status, days["days"].clone()), (200, json!([DAY])));
    assert_eq!(h.get("/api/symbols/IDX:001/brokers/days").await.0, 400);
    let (status, access) = h.get("/api/book-replay/access").await;
    assert_eq!((status, access["available"].clone()), (200, json!(false)));
    let (status, older) = h.get("/api/symbols/005930/trades/older?untilSec=36000").await;
    assert_eq!((status, older["trades"].clone()), (200, json!([])), "{older}");
    let (status, program) = h.get("/api/symbols/005930/program-trades").await;
    assert!((400..500).contains(&status), "{status} {program}");
    assert_eq!(program["error"]["manualActionRequired"], false);
    let (status, watch) = h.get("/api/watch/micro?symbols=005930").await;
    assert_eq!(status, 200, "{watch}");
    assert_eq!(h.get("/api/symbols/005930/investor-net-shares?from=2026-11-01&to=2026-11-09").await.0, 404);
    assert_eq!(h.get("/api/symbols/005930/investor-days?unit=amount&from=2026-11-01&to=2026-11-09").await.0, 404);
}

#[tokio::test]
async fn the_operator_key_walks_at_most_three_pages_for_older_trades_and_program_trades() {
    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    h.refresh().await;
    let (status, older) = h.get("/api/symbols/005930/trades/older?untilSec=36000&limit=500").await;
    assert_eq!(status, 200, "{older}");
    assert_eq!(older["source"], "api");
    let (status, program) = h.get("/api/symbols/005930/program-trades?pages=30").await;
    assert_eq!(status, 200, "{program}");
    assert_eq!(program["points"].as_array().unwrap().len(), 1);
    assert_eq!(h.get("/api/symbols/005930/program-trades").await.0, 200);
    let cursor = program["nextCursor"].as_str().expect("다음 묶음 커서");
    let (status, older) = h.get(&format!("/api/symbols/005930/program-trades?cursor={cursor}")).await;
    assert_eq!(status, 200, "{older}");
    assert_eq!(older["points"].as_array().unwrap().len(), 3);
    let calls: Vec<String> = broker.calls().into_iter().map(|(_, what, _)| what).collect();
    assert_eq!(calls, vec!["trades 005930 0", "trades 005930 1", "trades 005930 2", "program 005930 0", "program 005930 1", "program 005930 2", "program 005930 3"]);
}

#[tokio::test]
async fn operator_key_failures_on_collected_routes_reach_users_without_operator_details() {
    let broker = FakeBroker::with(Vec::new());
    broker.auth_broken.store(true, std::sync::atomic::Ordering::SeqCst);
    let h = with_broker(broker);
    write_symbols(h.shared());
    h.refresh().await;
    let (status, body) = h.get("/api/symbols/005930/program-trades").await;
    assert_eq!(status, 503, "{body}");
    assert_eq!(body["error"]["code"], "kiwoom_unavailable");
    assert_eq!(body["error"]["message"], server::http::SHARED_SOURCE_FAILURE);
    assert_eq!(body["error"]["manualActionRequired"], false);
}

#[tokio::test]
async fn an_empty_program_day_is_cached() {
    let broker = FakeBroker::with(Vec::new());
    broker.program_empty.store(true, std::sync::atomic::Ordering::SeqCst);
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    h.refresh().await;
    for _ in 0..3 {
        let (status, program) = h.get("/api/symbols/005930/program-trades").await;
        assert_eq!((status, program["points"].clone()), (200, json!([])), "{program}");
    }
    let calls: Vec<String> = broker.calls().into_iter().map(|(_, what, _)| what).collect();
    assert_eq!(calls, vec!["program 005930 0"]);
}

#[derive(Clone, Copy)]
enum FakeOverviewMode {
    Refuse,
    ProgramUnreachable,
    ServeDays,
}

struct FakeOverview {
    calls: std::sync::Mutex<Vec<(String, KstDate, KstDate, broker_io::market_source::Priority)>>,
    mode: FakeOverviewMode,
}

impl FakeOverview {
    fn new(mode: FakeOverviewMode) -> Arc<Self> {
        Arc::new(FakeOverview { calls: std::sync::Mutex::new(Vec::new()), mode })
    }

    fn push_call(&self, kind: &str, range: broker_io::market_source::DayRange, priority: broker_io::market_source::Priority) {
        self.calls.lock().unwrap().push((kind.to_owned(), range.from(), range.to(), priority));
    }

    fn calls(&self) -> Vec<(String, KstDate, KstDate, broker_io::market_source::Priority)> {
        self.calls.lock().unwrap().clone()
    }

    fn take_calls(&self) -> Vec<(String, KstDate, KstDate, broker_io::market_source::Priority)> {
        std::mem::take(&mut *self.calls.lock().unwrap())
    }
}

fn days_in_range(range: broker_io::market_source::DayRange) -> Vec<KstDate> {
    let mut out = Vec::new();
    let mut day = range.from();
    while day <= range.to() {
        out.push(day);
        day = day.add_days(1);
    }
    out
}

fn fake_day_history<T>(code: domain::StockCode, range: broker_io::market_source::DayRange, days: Vec<T>) -> browser_contract::DayHistory<T> {
    browser_contract::DayHistory {
        symbol: browser_contract::SymbolCode(domain::Symbol::Stock(code).as_wire()),
        from: browser_contract::KstDate(range.from()),
        to: browser_contract::KstDate(range.to()),
        coverage: browser_contract::RangeCoverage::WholeRange,
        days,
        source: browser_contract::Broker::Kiwoom,
        skipped_days: Vec::new(),
        undated_rows: Vec::new(),
        estimated_days: None,
    }
}

impl broker_io::market_source::OverviewSource for FakeOverview {
    fn broker(&self) -> browser_contract::Broker {
        browser_contract::Broker::Kiwoom
    }

    fn features(&self) -> broker_io::market_source::OverviewFeatures {
        broker_io::market_source::OverviewFeatures::of(broker_io::market_source::OverviewFeature::ALL)
    }

    fn is_open(&self) -> bool {
        true
    }

    fn index(&self, _: browser_contract::Market, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::MarketIndexSnapshot, broker_io::market_source::SourceError>> {
        refused()
    }

    fn sector_levels(&self, _: browser_contract::Market, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::IndexLevel>, broker_io::market_source::SourceError>> {
        refused()
    }

    fn sector_flows(&self, _: browser_contract::Market, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::SectorFlow>, broker_io::market_source::SourceError>> {
        refused()
    }

    fn trading_days(&self, _: browser_contract::Market, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::TradingDay>, broker_io::market_source::SourceError>> {
        refused()
    }

    fn investor_day(&self, _: browser_contract::Market, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::InvestorNetEok>, broker_io::market_source::SourceError>> {
        refused()
    }

    fn program_days(&self, _: browser_contract::Market, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::ProgramDay>, broker_io::market_source::SourceError>> {
        refused()
    }

    fn intraday_investors(&self, _: browser_contract::Market, _: KstTime, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::InvestorNetEok>, broker_io::market_source::SourceError>> {
        refused()
    }

    fn intraday_program(&self, _: browser_contract::Market, _: KstTime, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::IntradayProgram>, broker_io::market_source::SourceError>> {
        refused()
    }

    fn streaks(&self, _: broker_io::market_source::StreakSide, _: browser_contract::Market, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::StreakRow>, broker_io::market_source::SourceError>> {
        refused()
    }

    fn stock_investor_days(&self, code: domain::StockCode, unit: server::investor_days::InvestorUnit, range: broker_io::market_source::DayRange, _: KstTime, priority: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<browser_contract::DayHistory<server::investor_days::InvestorDay>, broker_io::market_source::SourceError>> {
        let what = match unit {
            server::investor_days::InvestorUnit::Amount => "investors-amount",
            server::investor_days::InvestorUnit::Shares => "investors-shares",
        };
        self.push_call(what, range, priority);
        match self.mode {
            FakeOverviewMode::Refuse | FakeOverviewMode::ProgramUnreachable => refused(),
            FakeOverviewMode::ServeDays => {
                let days = days_in_range(range)
                    .into_iter()
                    .map(|day| server::investor_days::InvestorDay {
                        day: browser_contract::KstDate(day),
                        close_won: 70_000,
                        change_rate_bp: 0,
                        volume: 1_000,
                        turnover_million_won: 70,
                        individual: -10,
                        foreign: 20,
                        institution: -10,
                        financial_investment: 0,
                        insurance: 0,
                        investment_trust: 0,
                        other_financial: 0,
                        bank: 0,
                        pension_fund: 0,
                        private_fund: 0,
                        government: 0,
                        other_corporation: 0,
                        domestic_foreign: 0,
                    })
                    .collect();
                Box::pin(async move { Ok(fake_day_history(code, range, days)) })
            }
        }
    }

    fn foreign_holdings(&self, code: domain::StockCode, range: broker_io::market_source::DayRange, _: KstTime, priority: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<browser_contract::DayHistory<browser_contract::ForeignHoldingDay>, broker_io::market_source::SourceError>> {
        self.push_call("foreign", range, priority);
        match self.mode {
            FakeOverviewMode::Refuse | FakeOverviewMode::ProgramUnreachable => refused(),
            FakeOverviewMode::ServeDays => {
                let days = days_in_range(range)
                    .into_iter()
                    .map(|day| browser_contract::ForeignHoldingDay { day: browser_contract::KstDate(day), shares: 1_000, weight_pct: 50.25 })
                    .collect();
                Box::pin(async move { Ok(fake_day_history(code, range, days)) })
            }
        }
    }

    fn stock_program_daily(&self, code: domain::StockCode, range: broker_io::market_source::DayRange, _: KstTime, priority: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<browser_contract::DayHistory<browser_contract::StockProgramDailyDay>, broker_io::market_source::SourceError>> {
        self.push_call("program-daily", range, priority);
        match self.mode {
            FakeOverviewMode::Refuse => refused(),
            FakeOverviewMode::ProgramUnreachable => {
                let failure = broker_io::market_source::SourceFailure::new(browser_contract::ApiErrorCode::KiwoomUnavailable, browser_contract::ApiErrorReason::NotConnected, "끊김");
                Box::pin(async move { Err(broker_io::market_source::SourceError::Failed(failure)) })
            }
            FakeOverviewMode::ServeDays => {
                let days = days_in_range(range)
                    .into_iter()
                    .map(|day| browser_contract::StockProgramDailyDay {
                        day: browser_contract::KstDate(day),
                        close_won: 70_000,
                        volume: 1_000,
                        sell_amount_million_won: 10,
                        buy_amount_million_won: 20,
                        net_buy_amount_million_won: 10,
                        sell_qty: 100,
                        buy_qty: 200,
                        net_buy_qty: 100,
                    })
                    .collect();
                Box::pin(async move { Ok(fake_day_history(code, range, days)) })
            }
        }
    }
}

fn with_overview(overview: Arc<FakeOverview>) -> Harness {
    let dir = work_dir();
    let market = server::shared_reads::OperatorMarket::Sources { market: FakeBroker::with(Vec::new()), overview, themes: None, news: None, rankings: None };
    let reads = Reads::with_market(&config(dir.path()), clock(), Some(market)).unwrap();
    let app = reads.router(None);
    Harness { reads, app, dir }
}

#[tokio::test]
async fn the_operator_key_reads_investors_and_daily_program_only_for_the_last_366_days_of_listed_stocks() {
    use broker_io::market_source::Priority;
    let overview = FakeOverview::new(FakeOverviewMode::Refuse);
    let h = with_overview(overview.clone());
    h.refresh().await;
    assert!(not_prepared(&h.get("/api/symbols/005930/program-series?period=D").await));
    write_symbols(h.shared());
    h.refresh().await;
    let today = KstDate::parse_yyyymmdd(DAY).unwrap();
    let earliest = today.add_days(-server::collected_host::SHARED_HISTORY_DAYS);
    for kind in ["investor-net-shares", "foreign-holdings"] {
        let (status, refused) = h.get(&format!("/api/symbols/005930/{kind}?from=1990-01-01&to=1990-01-02")).await;
        assert_eq!((status, refused["error"]["code"].as_str()), (400, Some("bad_request")), "{kind}: {refused}");
        assert_eq!(h.get(&format!("/api/symbols/005930/{kind}?from={}&to={}", earliest.add_days(-1), earliest)).await.0, 400, "{kind}");
        h.get(&format!("/api/symbols/005930/{kind}?from={earliest}&to={today}")).await;
    }
    assert_eq!(h.get(&format!("/api/symbols/005930/investor-days?from={earliest}&to={today}")).await.0, 400);
    assert_eq!(h.get(&format!("/api/symbols/005930/investor-days?unit=amount&from={}&to={}", earliest.add_days(-1), earliest)).await.0, 400);
    let (status, body) = h.get(&format!("/api/symbols/005930/investor-days?unit=amount&from={earliest}&to={today}")).await;
    assert_eq!((status, body["error"]["manualActionRequired"].as_bool()), (404, Some(false)));
    let (status, _) = h.get(&format!("/api/symbols/005930/investor-days?unit=shares&from={earliest}&to={today}")).await;
    assert_eq!(status, 404);
    let old = at("19900101", 0, 0).unix();
    assert_eq!(h.get(&format!("/api/symbols/005930/program-series?period=D&from={old}&to={}", old + 86_400)).await.0, 200);
    assert_eq!(h.get("/api/symbols/999999/program-series?period=D").await.0, 200);
    assert_eq!(h.get(&format!("/api/symbols/005930/program-series?period=D&from={old}")).await.0, 200);
    assert_eq!(
        overview.calls(),
        vec![
            ("investors-shares".to_owned(), earliest, today, Priority::Screen),
            ("foreign".to_owned(), earliest, today, Priority::Background),
            ("investors-amount".to_owned(), earliest, today, Priority::Screen),
            ("investors-shares".to_owned(), earliest, today, Priority::Screen),
            ("program-daily".to_owned(), earliest, today, Priority::Screen),
        ]
    );
    assert_eq!(h.get(&format!("/api/symbols/005930/program-series?period=D&from={}", i64::MAX)).await.1["error"]["code"], "bad_request");
}

#[tokio::test]
async fn investor_and_daily_program_routes_use_screen_then_screen_bulk_while_foreign_holdings_stays_background() {
    use broker_io::market_source::Priority;
    let overview = FakeOverview::new(FakeOverviewMode::ServeDays);
    let h = with_overview(overview.clone());
    write_symbols(h.shared());
    h.refresh().await;

    let d = |yyyymmdd: &str| KstDate::parse_yyyymmdd(yyyymmdd).unwrap();
    let (d03, d04, d05, d06, d07, d08) = (d("20261103"), d("20261104"), d("20261105"), d("20261106"), d("20261107"), d("20261108"));

    let program_seed = format!("/api/symbols/005930/program-series?period=D&from={}&to={}", at("20261105", 0, 0).unix(), at("20261106", 0, 0).unix());
    let program_wide = format!("/api/symbols/005930/program-series?period=D&from={}&to={}", at("20261103", 0, 0).unix(), at("20261108", 0, 0).unix());
    for (kind, seed_uri, wide_uri) in [
        ("investors-amount", "/api/symbols/005930/investor-days?unit=amount&from=2026-11-05&to=2026-11-06", "/api/symbols/005930/investor-days?unit=amount&from=2026-11-03&to=2026-11-08"),
        ("investors-shares", "/api/symbols/005930/investor-days?unit=shares&from=2026-11-05&to=2026-11-06", "/api/symbols/005930/investor-days?unit=shares&from=2026-11-03&to=2026-11-08"),
        ("investors-shares", "/api/symbols/000660/investor-net-shares?from=2026-11-05&to=2026-11-06", "/api/symbols/000660/investor-net-shares?from=2026-11-03&to=2026-11-08"),
        ("program-daily", program_seed.as_str(), program_wide.as_str()),
    ] {
        assert_eq!(h.get(seed_uri).await.0, 200, "{seed_uri}");
        assert_eq!(h.get(wide_uri).await.0, 200, "{wide_uri}");
        assert_eq!(
            overview.take_calls(),
            vec![
                (kind.to_owned(), d05, d06, Priority::Screen),
                (kind.to_owned(), d03, d04, Priority::Screen),
                (kind.to_owned(), d07, d08, Priority::ScreenBulk),
            ],
            "{wide_uri}"
        );
    }

    assert_eq!(h.get("/api/symbols/005930/foreign-holdings?from=2026-11-03&to=2026-11-08").await.0, 200);
    assert_eq!(overview.take_calls(), vec![("foreign".to_owned(), d03, d08, Priority::Background)]);
}

async fn kiwoom_mark(h: &Harness, path: &str) -> (u16, bool) {
    let response = h.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
    (response.status().as_u16(), response.headers().contains_key(server::micro_series::ANSWERED_BY_KIWOOM))
}

#[tokio::test]
async fn only_daily_program_rows_read_from_kiwoom_carry_the_kiwoom_mark() {
    let h = with_overview(FakeOverview::new(FakeOverviewMode::Refuse));
    h.refresh().await;
    assert_eq!(kiwoom_mark(&h, "/api/symbols/005930/program-series?period=D").await, (404, false), "종목 사전이 없으면 키움 답이 아니다");
    write_symbols(h.shared());
    h.refresh().await;
    assert_eq!(kiwoom_mark(&h, "/api/symbols/005930/program-series?period=D").await, (200, true));
    assert_eq!(kiwoom_mark(&h, "/api/symbols/999999/program-series?period=D").await, (200, false), "상장되지 않은 종목은 폴백으로 답한다");
    assert_eq!(kiwoom_mark(&h, "/api/symbols/005930/program-series?period=1m").await, (200, false));

    let unreachable = with_overview(FakeOverview::new(FakeOverviewMode::ProgramUnreachable));
    write_symbols(unreachable.shared());
    unreachable.refresh().await;
    assert_eq!(kiwoom_mark(&unreachable, "/api/symbols/005930/program-series?period=D").await, (200, false), "키움이 닿지 않아 폴백으로 답하면 표시가 없다");
}

#[tokio::test]
async fn shared_collected_reads_cap_their_day_span_and_watched_symbols() {
    let h = Harness::start();
    write_symbols(h.shared());
    h.refresh().await;
    let from = at(DAY, 9, 0).unix() - server::collected_host::SHARED_COLLECTED_DAYS * 86_400;
    for route in ["volume-profile", "tick-cvd?period=1m&", "tape-velocity?period=1m&"] {
        let separator = if route.ends_with('&') { "" } else { "?" };
        let (status, body) = h.get(&format!("/api/symbols/005930/{route}{separator}from={from}&to={}", at(DAY, 9, 0).unix())).await;
        assert_eq!((status, body["error"]["code"].as_str()), (400, Some("bad_request")), "{route}: {body}");
    }
    let (status, body) = h.get(&format!("/api/symbols/005930/volume-profile?from={}&to={}", from + 86_400, at(DAY, 9, 0).unix())).await;
    assert_eq!(status, 200, "{body}");
    let watched = (0..=server::collected_host::SHARED_WATCH_SYMBOLS).map(|n| format!("{:06}", 100_000 + n)).collect::<Vec<_>>().join(",");
    assert_eq!(h.get(&format!("/api/watch/micro?symbols={watched}")).await.0, 400);
    let (status, body) = h.get(&format!("/api/symbols/005930/volume-profile?from={}", i64::MAX)).await;
    assert_eq!((status, body["error"]["code"].as_str()), (400, Some("bad_request")), "{body}");
}

const CLOSED: &str = "20261106";

fn store_sql(recv_s: i64, buy_qty: i64) -> String {
    let mut columns = vec!["'005930_AL' AS symbol".to_owned(), format!("{}::BIGINT AS recv_ms", recv_s * 1000 + 250)];
    for fid in 141..=180 {
        let value = match fid {
            141 => "'삼  성 '".to_owned(),
            146 => "'030'".to_owned(),
            151 => "' 키움증권'".to_owned(),
            156 => "'050'".to_owned(),
            161 => "90::BIGINT".to_owned(),
            166 => "(-5)::BIGINT".to_owned(),
            171 => format!("{buy_qty}::BIGINT"),
            176 => "7::BIGINT".to_owned(),
            142..=145 | 147..=150 | 152..=155 | 157..=160 => "''".to_owned(),
            _ => "NULL::BIGINT".to_owned(),
        };
        columns.push(format!("{value} AS f{fid}"));
    }
    format!("SELECT {}", columns.join(", "))
}

fn write_hoga_store(hoga: &Path, rows: &[String]) {
    let folder = hoga.join("store").join(CLOSED);
    let parquet = folder.join("0F").join("056.parquet");
    std::fs::create_dir_all(parquet.parent().unwrap()).unwrap();
    let connection = duckdb::Connection::open_in_memory().unwrap();
    connection.execute_batch(&format!("SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)", rows.join(" UNION ALL "), parquet.display())).unwrap();
    let complete = json!({
        "format_version": 1,
        "verify": {"passed": true, "buckets": 64},
        "raw_files": {"collect-01/0900-000.jsonl.zst": 10, "collect-01/2000-000.jsonl.zst": 10},
        "stocks": [{"code": "005930", "key": "collect-01", "registered": true, "received": true, "gaps": [], "handoff": null}],
    });
    std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
}

fn write_archive_brokers(archive: &Path, date: &str, qty: i64) {
    let dir = archive.join(date).join("005930").join("hogaplay");
    std::fs::create_dir_all(&dir).unwrap();
    let sql = format!("SELECT 90500100::BIGINT AS ts_ms, 1::INTEGER AS seq, 'buy' AS side, 1::TINYINT AS rank, '키움증권' AS broker, {qty}::INTEGER AS qty_today, 12::INTEGER AS qty_delta");
    duckdb::Connection::open_in_memory().unwrap().execute_batch(&format!("SET threads = 1; COPY ({sql}) TO '{}' (FORMAT parquet)", dir.join("brokers.parquet").display())).unwrap();
}

#[tokio::test]
async fn keyless_users_read_the_hoga_store_and_the_hoga_archive() {
    let h = Harness::with(|dir| ReadsConfig { hoga_dir: Some(dir.join("hoga")), archive_dir: Some(dir.join("parquet")), ..config(dir) }, None);
    write_symbols(h.shared());
    write_hoga_store(&h.shared().join("hoga"), &[store_sql(at(CLOSED, 9, 0).unix() + 10, 100)]);
    write_archive_brokers(&h.shared().join("parquet"), "20240827", 420);
    h.refresh().await;
    let (status, days) = h.get("/api/symbols/005930/brokers/days").await;
    assert_eq!((status, days["days"].clone(), days["archiveDays"].clone()), (200, json!(["20240827", CLOSED]), json!(["20240827"])), "{days}");
    let (status, closed) = h.get(&format!("/api/symbols/005930/brokers?date={CLOSED}")).await;
    assert_eq!((status, closed["source"].as_str()), (200, Some("store")), "{closed}");
    assert_eq!(closed["snapshots"][0]["buys"][0]["qty"], 100);
    let (status, archived) = h.get("/api/symbols/005930/brokers?date=20240827").await;
    assert_eq!((status, archived["venueScope"].as_str()), (200, Some("krx_archive")), "{archived}");
    assert_eq!(archived["snapshots"][0]["buys"][0]["qty"], 420);
    assert_eq!(h.get("/api/book-replay/access").await.1["available"], true);
}

fn after_hours_flow_row(recv_s: i64, hhmmss: &str, ask: &str, bid: &str) -> shared_data::FlowRow {
    shared_data::FlowRow { recv_ms: recv_s * 1000 + 250, values: vec![Some(hhmmss.to_owned()), Some(ask.to_owned()), Some(bid.to_owned())] }
}

fn write_after_hours_flow(dir: &Path, rows: &[shared_data::FlowRow]) {
    write_after_hours_flow_of(dir, DAY, rows);
}

fn write_after_hours_flow_of(dir: &Path, date: &str, rows: &[shared_data::FlowRow]) {
    let path = shared_data::flow_path(dir, date, "0E", "005930", "collect-01");
    shared_data::FlowWriter::open(&path, shared_data::FlowDescription::new("0E", "005930", date, "collect-01", &[21, 131, 135])).unwrap().append(rows).unwrap();
}

fn after_hours_store_sql(recv_s: i64, hhmmss: &str, ask: i64, bid: i64) -> String {
    format!("SELECT '005930_AL' AS symbol, {}::BIGINT AS recv_ms, '{hhmmss}' AS f21, {ask}::BIGINT AS f131, {bid}::BIGINT AS f135", recv_s * 1000 + 250)
}

fn write_after_hours_store(hoga: &Path, rows: &[String]) {
    let folder = hoga.join("store").join(CLOSED);
    let parquet = folder.join("0E").join("056.parquet");
    std::fs::create_dir_all(parquet.parent().unwrap()).unwrap();
    duckdb::Connection::open_in_memory().unwrap().execute_batch(&format!("SET threads = 1; COPY ({}) TO '{}' (FORMAT parquet)", rows.join(" UNION ALL "), parquet.display())).unwrap();
    let complete = json!({
        "format_version": 1,
        "verify": {"passed": true, "buckets": 64},
        "raw_files": {"collect-01/0900-000.jsonl.zst": 10},
        "stocks": [{"code": "005930", "key": "collect-01", "registered": true, "received": true, "gaps": [], "handoff": null}],
    });
    std::fs::write(folder.join("complete.json"), complete.to_string()).unwrap();
}

#[tokio::test]
async fn keyless_users_read_the_last_after_hours_totals_of_today_from_the_shared_folder() {
    let h = Harness::start();
    write_symbols(h.shared());
    let day = |hour, minute, second| at(DAY, hour, minute).unix() + second;
    write_after_hours_flow(
        h.shared(),
        &[
            after_hours_flow_row(day(8, 29, 59), "082959", "9", "9"),
            after_hours_flow_row(day(8, 35, 12), "083512", "13770", "0"),
            after_hours_flow_row(day(8, 40, 59), "084059", "40", "0"),
            after_hours_flow_row(day(8, 41, 0), "084100", "77", "77"),
            after_hours_flow_row(day(15, 30, 5), "153005", "500", "600"),
            after_hours_flow_row(day(15, 59, 0), "155900", "0", "0"),
        ],
    );
    h.refresh().await;
    let (status, pre) = h.get(&format!("/api/symbols/005930/after-hours?date={DAY}&session=pre")).await;
    assert_eq!(status, 200, "{pre}");
    assert_eq!(pre, json!({"symbol": "005930", "date": DAY, "session": "pre", "totals": {"t": day(8, 40, 0) + 59, "askQty": 40, "bidQty": 0}}));
    let (status, post) = h.get(&format!("/api/symbols/005930/after-hours?date={DAY}&session=post")).await;
    assert_eq!(status, 200, "{post}");
    assert_eq!(post["totals"], json!({"t": day(15, 59, 0), "askQty": 0, "bidQty": 0}), "마지막이 0/0이어도 값이다");
    let (status, none) = h.get(&format!("/api/symbols/000660/after-hours?date={DAY}&session=pre")).await;
    assert_eq!((status, none["totals"].clone()), (200, json!(null)), "{none}");
}

#[tokio::test]
async fn keyless_users_read_the_open_move_reasons_of_today_from_the_shared_folder() {
    let h = Harness::start();
    let folder = h.shared().join("move-reasons");
    std::fs::create_dir_all(&folder).unwrap();
    let file = folder.join(format!("{DAY}.jsonl"));
    let news_at = at(DAY, 9, 41).unix();
    let theme_at = at(DAY, 9, 45).unix();
    let news = json!({"event": "reason_opened", "at": news_at, "code": "005930", "name": "삼성전자", "direction": "up", "kind": "news", "change_pct": 5.2, "traded_million_won": 2500,
        "detail": {"detail_type": "news", "reason": "HBM 공급 계약", "press": "이데일리", "article_time": "09:40:00", "article_id": "a1", "article_title": "[특징주] 삼성전자, HBM 공급 계약에 5% 강세", "source_kind": "featured_article"}});
    let theme = json!({"event": "reason_opened", "at": theme_at, "code": "005930", "name": "삼성전자", "direction": "up", "kind": "recommended_theme", "change_pct": 5.4, "traded_million_won": 2600,
        "detail": {"detail_type": "theme", "source": "recommended", "theme_name": "반도체", "peer_count": 12, "same_dir_count": 10, "avg_change_pct": 2.1, "peers": [{"code": "000660", "name": "SK하이닉스", "change_pct": 4.4}]}});
    let gone_open = json!({"event": "reason_opened", "at": news_at, "code": "035720", "name": "카카오", "direction": "down", "kind": "news", "change_pct": -3.0, "traded_million_won": 1500,
        "detail": {"detail_type": "news", "reason": "실적 부진", "press": "연합뉴스", "article_time": "09:30:00", "article_id": "a2", "article_title": "카카오 실적 부진", "source_kind": "featured_article"}});
    let gone_close = json!({"event": "reason_closed", "at": theme_at, "code": "035720", "direction": "down", "kind": "news", "cause": "direction_changed"});
    let lines: Vec<String> = [&news, &theme, &gone_open, &gone_close].iter().map(|line| line.to_string()).collect();
    std::fs::write(&file, format!("{}\n", lines.join("\n"))).unwrap();

    let (status, body) = h.get("/api/symbols/005930/move-reason").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        body,
        json!({"symbol": "005930", "direction": "up", "items": [
            {"since": news_at, "detail": {"kind": "news", "reason": "HBM 공급 계약", "press": "이데일리", "articleTime": "09:40:00", "title": "[특징주] 삼성전자, HBM 공급 계약에 5% 강세"}},
            {"since": theme_at, "detail": {"kind": "theme", "source": "recommended", "themeName": "반도체", "memberCount": 12, "sameDirectionCount": 10, "averageChangePct": 2.1, "peers": [{"code": "000660", "name": "SK하이닉스", "changePct": 4.4}]}},
        ]})
    );
    let (status, closed) = h.get("/api/symbols/035720/move-reason").await;
    assert_eq!((status, closed), (200, json!({"symbol": "035720", "direction": null, "items": []})));

    let (status, list) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!(status, 200, "{list}");
    assert_eq!(
        list,
        json!({"direction": "up", "items": [
            {"symbol": "005930", "name": "삼성전자", "direction": "up", "changePct": 5.4, "changePctAt": theme_at, "since": news_at, "tradedMillionWon": 2600,
                "primary": {"kind": "news", "reason": "HBM 공급 계약", "press": "이데일리", "articleTime": "09:40:00", "articleTitle": "[특징주] 삼성전자, HBM 공급 계약에 5% 강세"}},
        ]})
    );

    let news_close = json!({"event": "reason_closed", "at": theme_at + 60, "code": "005930", "direction": "up", "kind": "news", "cause": "below_threshold"});
    let mut appended = std::fs::OpenOptions::new().append(true).open(&file).unwrap();
    std::io::Write::write_all(&mut appended, format!("{news_close}\n").as_bytes()).unwrap();
    let (status, after) = h.get("/api/symbols/005930/move-reason").await;
    assert_eq!(status, 200, "{after}");
    let kinds: Vec<&str> = after["items"].as_array().unwrap().iter().map(|item| item["detail"]["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["theme"], "{after}");

    let (status, index) = h.get("/api/symbols/IDX:001/move-reason").await;
    assert_eq!(status, 400, "{index}");
}

#[tokio::test]
async fn keyless_users_read_the_move_reason_history_of_past_days_from_the_shared_folder() {
    let h = Harness::start();
    let folder = h.shared().join("move-reason-history");
    std::fs::create_dir_all(&folder).unwrap();
    let detail = json!({"detail_type": "theme", "source": "kiwoom", "theme_name": "조선", "peer_count": 5, "same_dir_count": 4, "avg_change_pct": -2.5, "peers": []});
    let line = |date: &str| json!({"date": date, "moves": [{"direction": "down", "peak_change_pct": -4.5, "reasons": [{"first_at": 1_795_000_000, "held_secs": 120, "detail": detail}]}]});
    std::fs::write(folder.join("005930.jsonl"), format!("{}\n{}\n", line("20260105"), line(DAY))).unwrap();

    let (status, body) = h.get("/api/symbols/005930/move-reasons/history").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        body,
        json!({"symbol": "005930", "days": [{"date": "2026-01-05", "moves": [{"direction": "down", "peakChangePct": -4.5, "reasons": [
            {"since": 1_795_000_000, "heldSecs": 120, "detail": {"kind": "theme", "source": "kiwoom", "themeName": "조선", "memberCount": 5, "sameDirectionCount": 4, "averageChangePct": -2.5, "peers": []}},
        ]}]}]})
    );
    let (status, index) = h.get("/api/symbols/IDX:001/move-reasons/history").await;
    assert_eq!(status, 400, "{index}");
}

#[tokio::test]
async fn keyless_users_read_the_last_after_hours_totals_of_a_closed_day_from_the_hoga_store() {
    let h = Harness::with(|dir| ReadsConfig { hoga_dir: Some(dir.join("hoga")), ..config(dir) }, None);
    write_symbols(h.shared());
    let day = |hour, minute, second| at(CLOSED, hour, minute).unix() + second;
    write_after_hours_store(
        &h.shared().join("hoga"),
        &[
            after_hours_store_sql(day(8, 35, 12), "083512", 13_770, 5),
            after_hours_store_sql(day(8, 40, 30), "084030", 12, 34),
            after_hours_store_sql(day(15, 40, 0), "154000", 0, 0),
        ],
    );
    h.refresh().await;
    let (status, pre) = h.get(&format!("/api/symbols/005930/after-hours?date={CLOSED}&session=pre")).await;
    assert_eq!(status, 200, "{pre}");
    assert_eq!(pre["totals"], json!({"t": day(8, 40, 0) + 30, "askQty": 12, "bidQty": 34}));
    let (status, post) = h.get(&format!("/api/symbols/005930/after-hours?date={CLOSED}&session=post")).await;
    assert_eq!((status, post["totals"].clone()), (200, json!({"t": day(15, 40, 0), "askQty": 0, "bidQty": 0})), "{post}");
    let (status, other_day) = h.get("/api/symbols/005930/after-hours?date=20261105&session=pre").await;
    assert_eq!((status, other_day["totals"].clone()), (200, json!(null)), "{other_day}");
}

#[tokio::test]
async fn keyless_users_read_after_hours_totals_of_a_past_day_from_the_flow_until_its_store_exists() {
    let h = Harness::with(|dir| ReadsConfig { hoga_dir: Some(dir.join("hoga")), ..config(dir) }, None);
    write_symbols(h.shared());
    let day = |hour, minute, second| at(CLOSED, hour, minute).unix() + second;
    write_after_hours_flow_of(h.shared(), CLOSED, &[after_hours_flow_row(day(8, 35, 12), "083512", "13770", "5"), after_hours_flow_row(day(8, 40, 30), "084030", "12", "34")]);
    h.refresh().await;
    let (status, pre) = h.get(&format!("/api/symbols/005930/after-hours?date={CLOSED}&session=pre")).await;
    assert_eq!((status, pre["totals"].clone()), (200, json!({"t": day(8, 40, 0) + 30, "askQty": 12, "bidQty": 34})), "{pre}");
    let (status, post) = h.get(&format!("/api/symbols/005930/after-hours?date={CLOSED}&session=post")).await;
    assert_eq!((status, post["totals"].clone()), (200, json!(null)), "{post}");
}

#[tokio::test]
async fn the_after_hours_route_refuses_indexes_and_malformed_queries() {
    let h = Harness::start();
    write_symbols(h.shared());
    h.refresh().await;
    for path in [
        format!("/api/symbols/IDX:001/after-hours?date={DAY}&session=pre"),
        "/api/symbols/005930/after-hours?date=2026-11-09&session=pre".to_owned(),
        "/api/symbols/005930/after-hours?session=pre".to_owned(),
        format!("/api/symbols/005930/after-hours?date={DAY}&session=lunch"),
        format!("/api/symbols/005930/after-hours?date={DAY}"),
    ] {
        assert_eq!(h.get(&path).await.0, 400, "{path}");
    }
}

#[tokio::test]
async fn after_hours_windows_follow_delayed_open_overrides_and_new_year_first_day() {
    let h = Harness::start();
    write_symbols(h.shared());
    let cal = h.shared().join("calendar");
    std::fs::create_dir_all(&cal).unwrap();
    std::fs::write(
        cal.join("overrides.json"),
        format!(r#"{{"version":1,"days":[{{"kind":"open_at","date":{DAY},"time":"10:00","reason":"수능"}}]}}"#),
    )
    .unwrap();
    std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20260101}]}"#).unwrap();

    let csat = |hour, minute, second| at(DAY, hour, minute).unix() + second;
    write_after_hours_flow(
        h.shared(),
        &[
            after_hours_flow_row(csat(8, 35, 0), "083500", "11", "1"),
            after_hours_flow_row(csat(9, 35, 0), "093500", "22", "2"),
            after_hours_flow_row(csat(9, 40, 59), "094059", "33", "3"),
            after_hours_flow_row(csat(9, 41, 0), "094100", "44", "4"),
            after_hours_flow_row(csat(15, 45, 0), "154500", "55", "5"),
            after_hours_flow_row(csat(16, 35, 0), "163500", "66", "6"),
            after_hours_flow_row(csat(17, 0, 59), "170059", "77", "7"),
            after_hours_flow_row(csat(17, 1, 0), "170100", "88", "8"),
        ],
    );

    let new_year_day = "20260102";
    let ny = |hour, minute, second| at(new_year_day, hour, minute).unix() + second;
    write_after_hours_flow_of(
        h.shared(),
        new_year_day,
        &[
            after_hours_flow_row(ny(8, 35, 0), "083500", "101", "1"),
            after_hours_flow_row(ny(9, 38, 0), "093800", "202", "2"),
            after_hours_flow_row(ny(15, 50, 0), "155000", "303", "3"),
            after_hours_flow_row(ny(16, 40, 0), "164000", "404", "4"),
        ],
    );

    h.refresh().await;

    let (status, pre) = h.get(&format!("/api/symbols/005930/after-hours?date={DAY}&session=pre")).await;
    assert_eq!(status, 200, "{pre}");
    assert_eq!(pre["totals"], json!({"t": csat(9, 40, 59), "askQty": 33, "bidQty": 3}));
    let (status, post) = h.get(&format!("/api/symbols/005930/after-hours?date={DAY}&session=post")).await;
    assert_eq!(status, 200, "{post}");
    assert_eq!(post["totals"], json!({"t": csat(17, 0, 59), "askQty": 77, "bidQty": 7}));

    let (status, ny_pre) = h.get(&format!("/api/symbols/005930/after-hours?date={new_year_day}&session=pre")).await;
    assert_eq!(status, 200, "{ny_pre}");
    assert_eq!(ny_pre["totals"], json!({"t": ny(9, 38, 0), "askQty": 202, "bidQty": 2}));
    let (status, ny_post) = h.get(&format!("/api/symbols/005930/after-hours?date={new_year_day}&session=post")).await;
    assert_eq!(status, 200, "{ny_post}");
    assert_eq!(ny_post["totals"], json!({"t": ny(15, 50, 0), "askQty": 303, "bidQty": 3}));
}

fn write_archive_snapshots(archive: &Path, date: &str, code: &str, ask_qty: i64) {
    let dir = archive.join(date).join(code).join("hogaplay");
    std::fs::create_dir_all(&dir).unwrap();
    let mut columns = vec!["90010000::BIGINT AS ts_ms".to_owned(), "1::INTEGER AS seq".to_owned()];
    for level in 1..=10_i64 {
        let (price, qty) = if level <= 4 { (76_000 + level * 100, ask_qty) } else { (0, 0) };
        columns.push(format!("{price}::BIGINT AS ask_p{level}, {qty}::BIGINT AS ask_q{level}"));
        let (price, qty) = if level <= 4 { (76_100 - level * 100, 200) } else { (0, 0) };
        columns.push(format!("{price}::BIGINT AS bid_p{level}, {qty}::BIGINT AS bid_q{level}"));
    }
    columns.push(format!("{}::BIGINT AS tot_ask, 800::BIGINT AS tot_bid", ask_qty * 4));
    let sql = format!("SELECT {}", columns.join(", "));
    duckdb::Connection::open_in_memory().unwrap().execute_batch(&format!("SET threads = 1; COPY ({sql}) TO '{}' (FORMAT parquet)", dir.join("snapshots.parquet").display())).unwrap();
}

fn write_shared_quote_minute(shared: &Path, date: &str, code: &str, ask_qty: i64) {
    let ladder = Ladder { asks: vec![LevelQty(76_100, ask_qty)], bids: vec![LevelQty(76_000, 200)] };
    let venue = VenueQuote { close: ladder.clone(), peak: ladder.clone(), price_max: ladder };
    let minute = QuoteMinute { minute: 540, close_sec: 32_410, single_price: false, combined: venue.clone(), krx: venue, nxt: VenueQuote::default() };
    write_closed_quotes(&closed_day_dir(shared, date), date, code, &ClosedQuotes { minutes: vec![minute], gaps: Vec::new() }).unwrap();
}

#[tokio::test]
async fn quote_minutes_fill_only_the_days_the_shared_folder_lacks_from_the_hoga_archive() {
    let h = Harness::with(|dir| ReadsConfig { archive_dir: Some(dir.join("parquet")), ..config(dir) }, None);
    let archive = h.shared().join("parquet");
    write_archive_snapshots(&archive, "20261103", "000660", 100);
    write_archive_snapshots(&archive, "20261104", "005930", 100);
    write_archive_snapshots(&archive, "20261105", "005930", 110);
    write_archive_snapshots(&archive, "20261106", "005930", 120);
    write_shared_quote_minute(h.shared(), "20261105", "000660", 7);
    write_shared_quote_minute(h.shared(), "20261106", "005930", 9);
    write_symbols(h.shared());
    h.refresh().await;

    let range = "period=1m&from=2026-11-02&to=2026-11-06";
    let (status, totals) = h.get(&format!("/api/symbols/005930/quote-totals?{range}")).await;
    assert_eq!(status, 200, "{totals}");
    let states: Vec<_> = totals["days"].as_array().unwrap().iter().map(|day| day["state"].as_str().unwrap()).collect();
    assert_eq!(states, ["none", "notCollected", "closed", "closed", "closed"], "{totals}");
    let first_ask = |date: &str| totals["points"].as_array().unwrap().iter().find(|point| point["t"].as_i64() == Some(at(date, 9, 0).unix())).map(|point| point["ask"].clone());
    assert_eq!([first_ask("20261104"), first_ask("20261105"), first_ask("20261106")], [Some(json!(400)), Some(json!(440)), Some(json!(9))], "{totals}");

    let (status, depth) = h.get("/api/symbols/005930/quote-depth?period=1m&from=2026-11-04&to=2026-11-04&source=close").await;
    assert_eq!(status, 200, "{depth}");
    assert_eq!(depth["points"][0]["asks"], json!([[76_100, 100], [76_200, 100], [76_300, 100], [76_400, 100]]), "{depth}");
    assert_eq!(depth["points"][0]["bids"][0], json!([76_000, 200]), "{depth}");
}

#[tokio::test]
async fn a_broken_archive_day_leaves_the_other_quote_minute_days_visible() {
    let h = Harness::with(|dir| ReadsConfig { archive_dir: Some(dir.join("parquet")), ..config(dir) }, None);
    let archive = h.shared().join("parquet");
    for date in ["20261104", "20261105", "20261106"] {
        write_archive_snapshots(&archive, date, "005930", 100);
    }
    std::fs::write(archive.join("20261105/005930/hogaplay/snapshots.parquet"), b"not a parquet file").unwrap();
    write_symbols(h.shared());
    h.refresh().await;

    let range = "period=1m&from=2026-11-04&to=2026-11-06";
    let states = |page: &Value| page["days"].as_array().unwrap().iter().map(|day| day["state"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    for path in ["quote-totals", "quote-depth"] {
        let (status, page) = h.get(&format!("/api/symbols/005930/{path}?{range}")).await;
        assert_eq!(status, 200, "{page}");
        assert_eq!(states(&page), ["closed", "notCollected", "closed"], "{page}");
        for date in ["20261104", "20261106"] {
            assert!(page["points"].as_array().unwrap().iter().any(|point| point["t"].as_i64() == Some(at(date, 9, 0).unix())), "{page}");
        }
    }

    write_archive_snapshots(&archive, "20261105", "005930", 100);
    let (status, repaired) = h.get(&format!("/api/symbols/005930/quote-totals?{range}")).await;
    assert_eq!(status, 200, "{repaired}");
    assert_eq!(states(&repaired), ["closed", "closed", "closed"], "{repaired}");
}

#[tokio::test]
async fn an_archive_day_that_cannot_be_opened_for_now_is_not_answered_as_not_collected() {
    use std::os::unix::fs::PermissionsExt;
    let h = Harness::with(|dir| ReadsConfig { archive_dir: Some(dir.join("parquet")), ..config(dir) }, None);
    let archive = h.shared().join("parquet");
    for date in ["20261104", "20261105"] {
        write_archive_snapshots(&archive, date, "005930", 100);
    }
    let blocked = archive.join("20261105/005930/hogaplay/snapshots.parquet");
    std::fs::set_permissions(&blocked, std::fs::Permissions::from_mode(0o000)).unwrap();
    write_symbols(h.shared());
    h.refresh().await;

    let range = "period=1m&from=2026-11-04&to=2026-11-05";
    for path in ["quote-totals", "quote-depth"] {
        let (status, failed) = h.get(&format!("/api/symbols/005930/{path}?{range}")).await;
        assert_eq!(status, 500, "{failed}");
    }

    std::fs::set_permissions(&blocked, std::fs::Permissions::from_mode(0o644)).unwrap();
    let (status, page) = h.get(&format!("/api/symbols/005930/quote-totals?{range}")).await;
    assert_eq!(status, 200, "{page}");
    assert_eq!([&page["days"][0]["state"], &page["days"][1]["state"]], ["closed", "closed"], "{page}");
}

#[tokio::test]
async fn quote_minutes_read_the_same_archive_index_as_the_other_collected_reads() {
    let h = Harness::with(|dir| ReadsConfig { archive_dir: Some(dir.join("parquet")), ..config(dir) }, None);
    let archive = h.shared().join("parquet");
    write_archive_snapshots(&archive, "20261104", "005930", 100);
    write_symbols(h.shared());
    h.refresh().await;
    let (status, days) = h.get("/api/symbols/005930/brokers/days").await;
    assert_eq!((status, days["archiveDays"].clone()), (200, json!(["20261104"])), "{days}");

    write_archive_snapshots(&archive, "20261105", "005930", 100);
    let (status, totals) = h.get("/api/symbols/005930/quote-totals?period=1m&from=2026-11-04&to=2026-11-05").await;
    assert_eq!(status, 200, "{totals}");
    assert_eq!([&totals["days"][0]["state"], &totals["days"][1]["state"]], ["closed", "none"], "{totals}");
}

#[tokio::test]
async fn keyless_users_get_watchlist_quotes_from_the_shared_snapshot_only() {
    let h = Harness::start();
    write_symbols(h.shared());
    let now = clock().now().unix();
    let body = shared_data::SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![snapshot_row("005930", 71000, 70000)], indices: Vec::new() };
    let fresh = Header::new(DataKind::SnapshotCombined, KstDate::parse_yyyymmdd(DAY).unwrap(), now, now, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotCombined, DAY, "json"), fresh, body).unwrap();
    h.refresh().await;
    let (status, quotes) = h.get("/api/quotes?symbols=005930,000660").await;
    assert_eq!(status, 200, "{quotes}");
    assert_eq!(quotes.as_array().unwrap().iter().map(|quote| (quote["symbol"].as_str().unwrap().to_owned(), quote["price"].as_f64())).collect::<Vec<_>>(), vec![("005930".to_owned(), Some(71000.0))]);
    assert_eq!(h.get("/api/quotes?symbols=000660").await, (200, json!([])));
}

struct FakeQuery {
    _dir: tempfile::TempDir,
    socket: std::path::PathBuf,
    asked: Arc<std::sync::Mutex<Vec<String>>>,
}

fn fake_query() -> FakeQuery {
    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let socket = dir.path().join("query.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let asked: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let seen = asked.clone();
    let app = Router::new().fallback(move |uri: axum::http::Uri| {
        let seen = seen.clone();
        async move {
            let target = uri.path_and_query().map(|path| path.as_str().to_owned()).unwrap_or_default();
            seen.lock().unwrap().push(target.clone());
            let cached = [(axum::http::header::CACHE_CONTROL, "max-age=3")];
            match uri.path() {
                "/api/symbols/999999/trades" => (axum::http::StatusCode::NOT_FOUND, cached, axum::Json(json!({"error": {"code": "unknown_symbol"}}))).into_response(),
                "/api/symbols/005930/program-series" if target.ends_with("period=W") => (axum::http::StatusCode::OK, [(server::micro_series::ANSWERED_BY_KIWOOM, "1")], cached, axum::Json(json!({"state": "ready", "echo": target}))).into_response(),
                "/api/symbols/005930/program-series" if target.ends_with("period=M") => (axum::http::StatusCode::OK, cached, axum::Json(json!({"state": "ready", "points": [], "echo": target}))).into_response(),
                "/api/symbols/000660/program-series" => (axum::http::StatusCode::NOT_FOUND, cached, axum::Json(json!({"error": {"code": "not_prepared"}}))).into_response(),
                _ => (axum::http::StatusCode::OK, cached, axum::Json(json!({"echo": target}))).into_response(),
            }
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    FakeQuery { _dir: dir, socket, asked }
}

fn answering_once_per_connection(socket: &Path) -> Arc<std::sync::atomic::AtomicUsize> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::UnixListener::bind(socket).unwrap();
    let answered = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = answered.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut chunk = [0u8; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = stream.read(&mut chunk).await.unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&chunk[..read]);
            }
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: x-internal-hop\r\nX-Internal-Hop: 1\r\n\r\n{}").await.unwrap();
            count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            drop(stream);
        }
    });
    answered
}

#[tokio::test]
async fn a_kept_connection_the_pool_closed_is_replaced_and_headers_named_by_connection_are_dropped() {
    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let socket = dir.path().join("query.sock");
    let answered = answering_once_per_connection(&socket);
    let h = with_query(&socket, 100, 100);
    for period in ["D", "W", "M"] {
        let response = h.app.clone().oneshot(Request::get(format!("/api/bars?symbol=005930&period={period}")).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), 200, "조회 풀이 닫은 연결은 새 연결로 다시 묻는다: {period}");
        assert!(response.headers().get("x-internal-hop").is_none(), "Connection에 적힌 머리글은 전하지 않는다");
        assert!(response.headers().get(axum::http::header::CONNECTION).is_none());
    }
    assert_eq!(answered.load(std::sync::atomic::Ordering::SeqCst), 3);
}

fn with_query(socket: &Path, per_second: u32, burst: u32) -> Harness {
    let socket = socket.to_owned();
    Harness::with(move |dir| ReadsConfig { query: Some(shared_reads::QuerySettings { socket, per_second, burst }), ..config(dir) }, None)
}

#[tokio::test]
async fn market_reads_go_to_the_query_pool_socket_with_their_status_and_body() {
    let query = fake_query();
    let h = with_query(&query.socket, 100, 100);
    let (status, page) = h.get("/api/bars?symbol=005930&period=D&limit=20").await;
    assert_eq!((status, page["echo"].as_str()), (200, Some("/api/bars?symbol=005930&period=D&limit=20")));
    let answered = h.app.clone().oneshot(Request::get("/api/bars?symbol=005930&period=W").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(answered.headers().get(axum::http::header::CACHE_CONTROL).and_then(|value| value.to_str().ok()), Some("max-age=3"), "조회 풀이 붙인 머리글도 그대로 전한다");
    assert_eq!(h.get("/api/quotes?codes=005930").await.0, 200, "현재가도 조회 풀이 답한다");
    assert_eq!(h.get("/api/symbols/005930/fundamentals").await.0, 200);
    let (status, failure) = h.get("/api/symbols/999999/trades").await;
    assert_eq!((status, failure["error"]["code"].as_str()), (404, Some("unknown_symbol")), "조회 풀의 오류도 그대로 전한다");
    for path in ["/api/symbols/005930/program-trades", "/api/symbols/005930/trades/older?until=0930", "/api/symbols/005930/investor-net-shares", "/api/symbols/005930/investor-days?unit=amount&from=2026-11-01&to=2026-11-09", "/api/symbols/005930/foreign-holdings", "/api/symbols/005930/program-series?period=D"] {
        assert_eq!(h.get(path).await.0, 200, "운영자 키 대신 조회 풀이 답한다: {path}");
    }
    assert_eq!(query.asked.lock().unwrap().len(), 11);
    assert!(not_prepared(&h.get("/api/symbols/005930").await), "종목 사전은 공용 자료에서 읽는다");
    assert_eq!(query.asked.lock().unwrap().len(), 11);
}

#[tokio::test]
async fn the_forward_itself_keeps_no_account_limit_whatever_the_query_settings_say() {
    let query = fake_query();
    let dir = work_dir();
    let settings = shared_reads::QuerySettings { socket: query.socket.clone(), per_second: 1, burst: 1 };
    let reads = Reads::new(&ReadsConfig { query: Some(settings.clone()), ..config(dir.path()) }, clock()).unwrap();
    assert_eq!(reads.query_settings(), Some(&settings));
    let h = Harness { app: reads.router(None).layer(axum::Extension(ReadAccount(ALICE))), reads, dir };
    for _ in 0..200 {
        assert_eq!(h.get("/api/bars?symbol=005930&period=D").await.0, 200);
    }
    assert_eq!(query.asked.lock().unwrap().len(), 200);
}

async fn answered_without_source(h: &Harness, path: &str) -> (u16, bool) {
    let response = h.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
    (response.status().as_u16(), response.extensions().get::<shared_reads::AnsweredWithoutSource>().is_some())
}

#[tokio::test]
async fn only_answers_that_never_reached_the_source_are_marked_so() {
    let query = fake_query();
    let h = with_query(&query.socket, 100, 100);
    assert_eq!(answered_without_source(&h, "/api/bars?symbol=005930&period=D").await, (200, false));
    assert_eq!(answered_without_source(&h, "/api/symbols/005930/program-series?period=D").await, (200, false), "조회 풀에 묻고 폴백한 답은 센다");
    assert_eq!(answered_without_source(&h, "/api/symbols/005930/program-series?period=1m").await, (200, true), "수집 파일로 답한다");

    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let away = with_query_and_saved_days(&dir.path().join("missing.sock"));
    away.refresh().await;
    assert_eq!(answered_without_source(&away, "/api/bars?symbol=005930&period=D").await, (200, true), "저장해 둔 일봉으로 답한다");
}

#[tokio::test]
async fn program_series_asks_the_query_pool_only_for_daily_rows_and_otherwise_answers_from_local_files() {
    let query = fake_query();
    let h = with_query(&query.socket, 100, 100);
    let (status, intraday) = h.get("/api/symbols/005930/program-series?period=1m").await;
    assert_eq!((status, intraday["state"].as_str()), (200, Some("not_collected")), "장중 분 단위는 이 서버의 수집 파일로 답한다");
    assert!(query.asked.lock().unwrap().is_empty());
    let (status, daily) = h.get("/api/symbols/005930/program-series?period=D").await;
    assert_eq!(query.asked.lock().unwrap().as_slice(), ["/api/symbols/005930/program-series?period=D"]);
    assert_eq!((status, daily["state"].as_str(), daily.get("echo")), (200, Some("not_collected"), None), "조회 풀이 키움 일별 자료를 주지 못하면 이 서버의 일별 폴백으로 답한다");
    let (status, weekly) = h.get("/api/symbols/005930/program-series?period=W").await;
    assert_eq!((status, weekly["echo"].as_str()), (200, Some("/api/symbols/005930/program-series?period=W")), "조회 풀이 키움 자료로 답하면 그대로 전한다");
    let weekly = h.app.clone().oneshot(Request::get("/api/symbols/005930/program-series?period=W").body(Body::empty()).unwrap()).await.unwrap();
    assert!(!weekly.headers().contains_key(server::micro_series::ANSWERED_BY_KIWOOM), "키움 표시는 api 밖으로 내보내지 않는다");
    let (status, monthly) = h.get("/api/symbols/005930/program-series?period=M").await;
    assert_eq!((status, monthly["state"].as_str(), monthly.get("echo")), (200, Some("not_collected"), None), "키움 표시 없이 ready로 답한 폴백은 이 서버의 일별 폴백으로 바꾼다");
    let (status, unprepared) = h.get("/api/symbols/000660/program-series?period=D").await;
    assert_eq!((status, unprepared.get("error")), (200, None), "조회 풀이 종목 사전이 없다고 답해도 이 서버의 일별 폴백으로 답한다");

    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let away = with_query(&dir.path().join("missing.sock"), 100, 100);
    for period in ["1m", "D"] {
        assert_eq!(away.get(&format!("/api/symbols/005930/program-series?period={period}")).await.0, 200, "조회 풀이 없어도 이 서버가 답한다: {period}");
    }
}

#[tokio::test]
async fn without_the_query_pool_market_reads_are_unavailable_for_a_moment() {
    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let h = with_query(&dir.path().join("missing.sock"), 100, 100);
    let (status, failure) = h.get("/api/bars?symbol=005930&period=D").await;
    assert_eq!((status, failure["error"]["code"].as_str(), failure["error"]["reason"].as_str()), (503, Some("kiwoom_unavailable"), Some("kiwoom_unreachable")));
    assert!(failure["error"]["retryAt"].as_i64().is_some());
}

#[tokio::test]
async fn a_day_summary_comes_from_a_fresh_snapshot_and_falls_back_to_the_broker_when_the_snapshot_is_stale() {
    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    let stale_at = clock().now().unix() - 600;
    let body = shared_data::SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![snapshot_row("005930", 71000, 70000)], indices: Vec::new() };
    let stale = Header::new(DataKind::SnapshotCombined, KstDate::parse_yyyymmdd(DAY).unwrap(), stale_at, stale_at, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotCombined, DAY, "json"), stale, body).unwrap();
    h.refresh().await;
    assert_eq!(h.get("/api/symbols/005930/day-summary").await.0, 200);
    assert_eq!(broker.calls().into_iter().map(|(_, what, _)| what).collect::<Vec<_>>(), vec!["day-summary 005930 Combined".to_owned()], "장중 10분 묵은 스냅샷은 쓰지 않는다");
}

#[tokio::test]
async fn a_snapshot_day_summary_leaves_untraded_fields_empty_like_kiwoom() {
    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    write_symbols(h.shared());
    let now = clock().now().unix();
    let row = shared_data::SnapshotRow { code: "005930".into(), day: DAY.into(), current_won: 70000, base_won: 70000, open_won: 0, high_won: 0, low_won: 0, volume: 0, traded_million_won: 0, traded_at: None };
    let body = shared_data::SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![row], indices: Vec::new() };
    let fresh = Header::new(DataKind::SnapshotCombined, KstDate::parse_yyyymmdd(DAY).unwrap(), now, now, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotCombined, DAY, "json"), fresh, body).unwrap();
    h.refresh().await;
    let (status, summary) = h.get("/api/symbols/005930/day-summary").await;
    assert_eq!(status, 200, "{summary}");
    assert_eq!(summary["price"], 70000.0);
    assert!(summary["open"].is_null() && summary["high"].is_null() && summary["low"].is_null(), "체결 전 0은 비운다: {summary}");
    assert!(broker.calls().is_empty());
}

#[tokio::test]
async fn breadth_counts_the_krx_snapshot_without_exchange_traded_products_and_says_which_stocks_moved_the_index() {
    let copy_of = |dir: &Path| {
        let operator = server::shared_reads::ScreenerStore::open(&dir.join("operator.duckdb")).unwrap();
        let listing = |code: &str, name: &str, shares| broker_io::kiwoom::wire::ScreenerListing {
            code: domain::StockCode::parse(code).unwrap(),
            name: name.into(),
            listed_on: None,
            excludable_as: vec![],
            market: browser_contract::Market::Kospi,
            listed_shares: std::num::NonZeroU64::new(shares),
        };
        operator.replace_listing(&[listing("005930", "삼성전자", 300), listing("000660", "SK하이닉스", 100)]).unwrap();
        let copy = dir.join("screener-copy.duckdb");
        operator.export_copy(&copy).unwrap();
        copy
    };
    let h = Harness::with(|dir| ReadsConfig { screener_db: Some(copy_of(dir)), ..config(dir) }, None);
    write_symbols(h.shared());
    h.refresh().await;
    assert!(not_prepared(&h.get("/api/market-overview/breadth").await));

    let now = clock().now().unix();
    let row = |code: &str, current_won| shared_data::SnapshotRow {
        code: code.into(),
        day: DAY.into(),
        current_won,
        base_won: 100,
        open_won: 100,
        high_won: 120,
        low_won: 90,
        volume: 1,
        traded_million_won: 1,
        traded_at: Some(now),
    };
    let kospi = shared_data::IndexRow { code: "001".into(), name: "종합".into(), level: 2_650.0, change_rate: 1.8, trade_million_won: 1 };
    let body = shared_data::SnapshotBody { closing: false, requested: 3, missing: 0, stocks: vec![row("005930", 99), row("000660", 110), row("069500", 120)], indices: vec![kospi] };
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotKrx, DAY, "json"), Header::new(DataKind::SnapshotKrx, KstDate::parse_yyyymmdd(DAY).unwrap(), now, now, Vec::new()), body).unwrap();
    let sample = browser_contract::market_overview::MarketBreadthSample { minute: 540, counts: [0, 0, 0, 1, 1, 0, 0, 0, 0] };
    let samples = shared_data::MarketBreadthBody { samples: vec![sample] };
    write_snapshot_at(data_path(h.shared(), DataKind::MarketBreadth, DAY, "json"), Header::new(DataKind::MarketBreadth, KstDate::parse_yyyymmdd(DAY).unwrap(), now, now, Vec::new()), samples).unwrap();
    h.refresh().await;

    let (status, card) = h.get("/api/market-overview/breadth").await;
    assert_eq!(status, 200, "{card}");
    assert_eq!(card["today"]["counts"], json!([0, 0, 0, 1, 0, 0, 0, 0, 1]));
    assert_eq!(card["today"]["samples"], json!([{"minute": 540, "counts": [0, 0, 0, 1, 1, 0, 0, 0, 0]}]));
    assert_eq!(card["today"]["kospi"]["changeRate"], json!(1.8));
    assert_eq!((&card["today"]["kospi"]["rising"][0]["name"], &card["today"]["kospi"]["falling"][0]["name"]), (&json!("SK하이닉스"), &json!("삼성전자")));
    assert_eq!(card["today"]["kosdaq"], Value::Null);
    let largest: Vec<&str> = card["today"]["largest"].as_array().unwrap().iter().map(|stock| stock["name"].as_str().unwrap()).collect();
    assert_eq!(largest, vec!["삼성전자", "SK하이닉스"]);
    assert_eq!((card["days"].as_array().unwrap().len(), &card["days"][0]["risingPct"]), (1, &json!(50.0)));
}

#[tokio::test]
async fn shared_screener_overlays_intraday_live_micro_and_refreshes_cache_on_update() {
    let setup_copy = |dir: &Path| {
        let operator = server::shared_reads::ScreenerStore::open(&dir.join("operator.duckdb")).unwrap();
        let prev = KstDate::new(2026, 11, 6).unwrap();
        let code = domain::StockCode::parse("005930").unwrap();
        operator
            .replace_listing(&[broker_io::kiwoom::wire::ScreenerListing {
                code,
                name: "삼성전자".into(),
                listed_on: Some(prev),
                excludable_as: vec![],
                market: browser_contract::Market::Kospi,
                listed_shares: std::num::NonZeroU64::new(1_000_000),
            }])
            .unwrap();
        operator.extend_calendar(&[prev]).unwrap();
        let p = domain::Price::from_centi(7_000_000).unwrap();
        let bar = server::screener::store::DayBar {
            day: prev,
            ohlcv: domain::Ohlcv::try_new(p, p, p, p, domain::Volume(10_000)).unwrap(),
            traded: broker_io::kiwoom::wire::MillionWon(700),
        };
        operator.write(&[server::screener::store::Write::Replace { code, bars: vec![bar] }]).unwrap();
        operator.set_last_day(prev).unwrap();
        let copy = dir.join("screener-copy.duckdb");
        operator.export_copy(&copy).unwrap();
        copy
    };
    let h = Harness::with(|dir| ReadsConfig { screener_db: Some(setup_copy(dir)), ..config(dir) }, None);
    write_symbols(h.shared());
    let now = clock().now().unix();
    let row = shared_data::SnapshotRow {
        code: "005930".into(),
        day: DAY.into(),
        current_won: 72_000,
        base_won: 70_000,
        open_won: 71_000,
        high_won: 72_500,
        low_won: 70_500,
        volume: 20_000,
        traded_million_won: 1_440,
        traded_at: Some(now),
    };
    let body = shared_data::SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![row], indices: Vec::new() };
    let fresh = Header::new(DataKind::SnapshotKrx, KstDate::parse_yyyymmdd(DAY).unwrap(), now, now, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(h.shared(), DataKind::SnapshotKrx, DAY, "json"), fresh, body).unwrap();
    h.refresh().await;

    write_micro_live(
        h.shared(),
        &MicroLiveSnapshot {
            format_version: MICRO_LIVE_FORMAT_VERSION,
            date: 20_261_109,
            key: "k1".into(),
            updated_at_ms: now * 1000,
            rows: std::collections::BTreeMap::from([(
                "005930".into(),
                MicroLiveRow { program_net_won: 500_000_000, program_recv_ms: now * 1000, whale_net_won: 200_000_000, vi_count: 1 },
            )]),
        },
    )
    .unwrap();

    let screen = json!({"id": "S-live", "name": "일반 신고가", "markets": [], "exclude": [], "conditions": [{"kind": "new_high", "period": "D", "field": "high", "n": 1, "recentBars": 1}]});
    let run_once = || async {
        h.send(Request::post("/api/screener/run").header("content-type", "application/json").body(Body::from(screen.to_string())).unwrap()).await
    };

    let (status1, body1) = run_once().await;
    assert_eq!(status1, 200, "{body1}");
    assert_eq!(body1["rows"][0]["programNetMillionWon"], json!(500));
    assert_eq!(body1["rows"][0]["whaleNetMillionWon"], json!(200));
    assert_eq!(body1["rows"][0]["viCount"], json!(1));

    write_micro_live(
        h.shared(),
        &MicroLiveSnapshot {
            format_version: MICRO_LIVE_FORMAT_VERSION,
            date: 20_261_109,
            key: "k1".into(),
            updated_at_ms: (now + 5) * 1000,
            rows: std::collections::BTreeMap::from([(
                "005930".into(),
                MicroLiveRow { program_net_won: 950_000_000, program_recv_ms: (now + 5) * 1000, whale_net_won: 350_000_000, vi_count: 2 },
            )]),
        },
    )
    .unwrap();

    let (status2, body2) = run_once().await;
    assert_eq!(status2, 200, "{body2}");
    assert_eq!(body2["rows"][0]["programNetMillionWon"], json!(950));
    assert_eq!(body2["rows"][0]["whaleNetMillionWon"], json!(350));
    assert_eq!(body2["rows"][0]["viCount"], json!(2));
}

fn saved_days_copy(dir: &Path) -> std::path::PathBuf {
    use server::screener::store::{DayBar, Write};
    let operator = server::shared_reads::ScreenerStore::open(&dir.join("saved-operator.duckdb")).unwrap();
    let today = KstDate::parse_yyyymmdd(DAY).unwrap();
    let bars = (1..=3).rev().map(|back| {
        let price = domain::Price::from_centi((70_000 + back as u64) * 100).unwrap();
        DayBar { day: today.add_days(-back), ohlcv: domain::Ohlcv::try_new(price, price, price, price, domain::Volume(1_000)).unwrap(), traded: broker_io::kiwoom::wire::MillionWon(70) }
    }).collect();
    operator.write(&[Write::Extend { code: domain::StockCode::parse("005930").unwrap(), bars, reached_origin: true }]).unwrap();
    let copy = dir.join("saved-copy.duckdb");
    operator.export_copy(&copy).unwrap();
    copy
}

fn pool_answering(status: u16, body: Value) -> FakeQuery {
    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let socket = dir.path().join("query.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let asked: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let seen = asked.clone();
    let app = Router::new().fallback(move |uri: axum::http::Uri| {
        let (seen, body) = (seen.clone(), body.clone());
        async move {
            seen.lock().unwrap().push(uri.to_string());
            (axum::http::StatusCode::from_u16(status).unwrap(), axum::Json(body)).into_response()
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    FakeQuery { _dir: dir, socket, asked }
}

fn with_query_and_saved_days(socket: &Path) -> Harness {
    let socket = socket.to_owned();
    Harness::with(move |dir| ReadsConfig { query: Some(shared_reads::QuerySettings { socket, per_second: 100, burst: 100 }), screener_db: Some(saved_days_copy(dir)), ..config(dir) }, None)
}

fn assert_saved_days(page: &Value) {
    assert_eq!(page["source"], json!("saved"), "{page}");
    assert_eq!(page["bars"].as_array().map(Vec::len), Some(3), "{page}");
    assert_eq!(page["closedThrough"], json!(KstDate::parse_yyyymmdd(DAY).unwrap().add_days(-1).to_string()), "{page}");
    assert_eq!(page["current"], Value::Null, "{page}");
}

#[tokio::test]
async fn without_the_query_pool_chart_bars_come_from_the_saved_daily_copy() {
    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let h = with_query_and_saved_days(&dir.path().join("missing.sock"));
    let (status, page) = h.get("/api/bars?symbol=005930&period=D").await;
    assert_eq!(status, 200, "{page}");
    assert_saved_days(&page);
    let (status, failure) = h.get("/api/bars?symbol=000660&period=D").await;
    assert_eq!((status, failure["error"]["reason"].as_str()), (503, Some("kiwoom_unreachable")), "저장 자료가 없는 종목은 그대로 잠시 못 한다고 답한다: {failure}");
}

#[tokio::test]
async fn a_pool_that_cannot_reach_the_broker_is_answered_with_saved_days_but_a_rate_limit_is_passed_on() {
    let outage = json!({"error": {"code": "kiwoom_unavailable", "message": "x", "reason": "upstream_maintenance", "retryAt": 1, "manualActionRequired": false}});
    let pool = pool_answering(503, outage);
    let h = with_query_and_saved_days(&pool.socket);
    let (status, page) = h.get("/api/bars?symbol=005930&period=D").await;
    assert_eq!(status, 200, "{page}");
    assert_saved_days(&page);
    assert_eq!(pool.asked.lock().unwrap().len(), 1);

    let limited = json!({"error": {"code": "kiwoom_unavailable", "message": "x", "reason": "rate_limited", "retryAt": 1, "manualActionRequired": false}});
    let pool = pool_answering(503, limited);
    let h = with_query_and_saved_days(&pool.socket);
    let (status, failure) = h.get("/api/bars?symbol=005930&period=D").await;
    assert_eq!((status, failure["error"]["reason"].as_str()), (503, Some("rate_limited")), "{failure}");

    let pool = pool_answering(503, json!({"error": {"code": "kiwoom_unavailable", "message": "x", "reason": "upstream_maintenance", "retryAt": 1, "manualActionRequired": false}}));
    let h = with_query_and_saved_days(&pool.socket);
    let (status, _) = h.get("/api/quotes?symbols=005930").await;
    assert_eq!(status, 503, "봉이 아닌 조회는 저장 자료로 바꾸지 않는다");
}

#[tokio::test]
async fn a_broker_whose_upstream_is_down_is_answered_with_saved_days_and_recovers_without_them() {
    let broker = FakeBroker::with(vec![(domain::Period::Day, KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(0, 0, 0).unwrap()), 71_000)]);
    broker.upstream_down.store(true, std::sync::atomic::Ordering::SeqCst);
    let dir = work_dir();
    write_symbols(dir.path());
    let config = ReadsConfig { screener_db: Some(saved_days_copy(dir.path())), ..config(dir.path()) };
    let reads = Reads::with_market(&config, clock(), Some(server::shared_reads::OperatorMarket::Source(broker.clone()))).unwrap();
    let h = Harness { app: reads.router(None), reads, dir };
    h.refresh().await;
    let (status, page) = h.get("/api/bars?symbol=005930&period=D").await;
    assert_eq!(status, 200, "{page}");
    assert_saved_days(&page);

    broker.upstream_down.store(false, std::sync::atomic::Ordering::SeqCst);
    let (status, live) = h.get("/api/bars?symbol=005930&period=D").await;
    assert_eq!(status, 200, "{live}");
    assert_ne!(live["source"], json!("saved"), "{live}");
    assert_eq!((&live["bars"], &live["current"]["c"]), (&json!([]), &json!(71_000.0)), "저장 봉은 시세 캐시에 남지 않는다: {live}");
}

#[derive(Default)]
struct FakeRankings {
    asked: std::sync::Mutex<Vec<Ranking>>,
}

impl RankingSource for FakeRankings {
    fn name(&self) -> &'static str {
        "fake"
    }

    fn kinds(&self) -> &'static [RankingKind] {
        &RankingKind::ALL
    }

    fn choices(&self, _: RankingKind) -> RankingChoices {
        RankingChoices { venues: vec![Venue::Combined, Venue::Krx, Venue::Nxt], ..RankingChoices::default() }
    }

    fn page<'a>(&'a self, ranking: &'a Ranking, _: Option<&'a broker_io::market_source::Cursor>, _: &'a mut Demand) -> futures::future::BoxFuture<'a, Result<RankingFetch, RankingError>> {
        self.asked.lock().unwrap().push(*ranking);
        let shared = row("000660");
        let ranked = RankedRow { code: domain::StockCode::parse("000660").unwrap(), name: shared.name, price: shared.price, change_rate: shared.change_rate, figures: shared.figures };
        Box::pin(async move { Ok(RankingFetch { rows: vec![ranked], next: None, continues_without_cursor: false }) })
    }
}

fn trade_amount_on(venue: Venue) -> Ranking {
    Ranking::TradeAmount { market: RankingMarket::All, venue, excludes: KEEP_ALL, exclude_managed: false }
}

#[tokio::test]
async fn a_ranking_nobody_prepared_is_fetched_once_through_the_query_pool_and_a_prepared_one_never_is() {
    let rankings = Arc::new(FakeRankings::default());
    let pool_dir = work_dir();
    write_symbols(pool_dir.path());
    let market = server::shared_reads::OperatorMarket::Sources { market: FakeBroker::with(Vec::new()), overview: Arc::new(server::market_overview::KiwoomOverview::new(broker_io::kiwoom::rest::KiwoomRest::new(Arc::new(SilentTransport), broker_io::kiwoom::auth::KiwoomAuth::keyless(None), clock()))), themes: None, news: None, rankings: Some(rankings.clone()) };
    let pool = Reads::with_market(&config(pool_dir.path()), clock(), Some(market)).unwrap();
    pool.refresh(pool_dir.path()).await;
    let socket_dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let socket = socket_dir.path().join("query.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let pool_app = pool.router(None);
    tokio::spawn(async move { axum::serve(listener, pool_app).await.unwrap() });

    let h = with_query(&socket, 100, 100);
    write_symbols(h.shared());
    write_rankings(h.shared(), &["005930"]);
    h.refresh().await;
    for venue in [Venue::Krx, Venue::Nxt, Venue::Krx] {
        let (status, page) = h.rank(trade_amount_on(venue), 1).await;
        assert_eq!(status, 200, "{venue:?}: {page}");
        assert_eq!((page["rows"][0]["code"].as_str(), page["end"].as_bool()), (Some("000660"), Some(true)), "{venue:?}: {page}");
    }
    assert_eq!(*rankings.asked.lock().unwrap(), [trade_amount_on(Venue::Krx), trade_amount_on(Venue::Nxt)], "같은 조건은 받아 둔 순위를 다시 쓴다");

    let (status, prepared) = h.rank(trade_amount(), 1).await;
    assert_eq!((status, prepared["rows"][0]["code"].as_str()), (200, Some("005930")), "{prepared}");
    assert!(not_prepared(&h.rank(trade_amount_on(Venue::Krx), 6).await), "미리 준비한 순위와 같은 쪽수까지만 받는다");
    assert_eq!(rankings.asked.lock().unwrap().len(), 2);

    let refusing = h.app.clone().layer(axum::Extension(shared_reads::SourceAdmission::new(|| Some(axum::http::StatusCode::TOO_MANY_REQUESTS.into_response()))));
    let limited = |venue| {
        let body = json!({"ranking": trade_amount_on(venue), "pages": 1, "trigger": "refresh"}).to_string();
        let app = refusing.clone();
        async move { app.oneshot(Request::post("/api/rankings").body(Body::from(body)).unwrap()).await.unwrap().status().as_u16() }
    };
    assert_eq!(limited(Venue::Combined).await, 200, "미리 준비한 순위는 시세 조회 한도를 쓰지 않는다");
    assert_eq!(limited(Venue::Krx).await, 429);
}

#[tokio::test]
async fn an_unprepared_ranking_is_unavailable_for_a_moment_without_the_query_pool() {
    let dir = tempfile::Builder::new().prefix("sq").tempdir_in("/tmp").unwrap();
    let h = with_query(&dir.path().join("missing.sock"), 100, 100);
    let (status, failure) = h.rank(trade_amount_on(Venue::Krx), 1).await;
    assert_eq!((status, failure["error"]["reason"].as_str()), (503, Some("kiwoom_unreachable")), "{failure}");
}

struct SilentTransport;

impl broker_io::kiwoom::transport::Transport for SilentTransport {
    fn send(&self, _: broker_io::kiwoom::transport::HttpRequest) -> futures::future::BoxFuture<'static, Result<broker_io::kiwoom::transport::HttpResponse, broker_io::kiwoom::transport::TransportError>> {
        Box::pin(async { Err(broker_io::kiwoom::transport::TransportError::refused()) })
    }
}

#[tokio::test]
async fn a_link_closed_by_an_upstream_that_does_not_answer_is_answered_with_saved_days_but_one_never_connected_is_not() {
    use broker_io::kiwoom::rest::Access;
    for (access, answered_saved) in [(Access::Interrupted { retry_at: None }, true), (Access::Closed, false)] {
        let rest = broker_io::kiwoom::rest::KiwoomRest::new(Arc::new(SilentTransport), broker_io::kiwoom::auth::KiwoomAuth::keyless(None), clock());
        rest.set_access(access);
        let dir = work_dir();
        write_symbols(dir.path());
        let config = ReadsConfig { screener_db: Some(saved_days_copy(dir.path())), ..config(dir.path()) };
        let reads = Reads::with_market(&config, clock(), Some(server::shared_reads::OperatorMarket::Kiwoom(rest))).unwrap();
        let h = Harness { app: reads.router(None), reads, dir };
        h.refresh().await;
        let (status, page) = h.get("/api/bars?symbol=005930&period=D").await;
        if answered_saved {
            assert_eq!(status, 200, "{access:?}: {page}");
            assert_saved_days(&page);
        } else {
            assert_eq!(status, 503, "{access:?}: {page}");
            assert!(page.get("bars").is_none(), "{access:?}: {page}");
        }
    }
}

#[tokio::test]
async fn shared_reads_recomputes_market_overview_phase_on_sunday_and_weekday_holidays() {
    let friday = KstDate::new(2026, 12, 4).unwrap();
    let friday_received = KstTime::from_kst_civil(friday, TimeOfDay::hms(19, 59, 47).unwrap()).unix();
    let mut card = index_card("kospi", 2500.0);
    card["context"]["phase"] = json!("afterMarket");
    card["context"]["receivedAt"] = json!(friday_received);
    let mut turnover = turnover_card("kospi", "20", 20.0);
    turnover["context"]["phase"] = json!("afterMarket");
    turnover["context"]["receivedAt"] = json!(friday_received);
    let body: OverviewBody = serde_json::from_value(json!({
        "kospi": {"index": card, "turnover": [turnover], "flow": []},
        "kosdaq": {"index": index_card("kosdaq", 800.0), "turnover": [], "flow": []}
    }))
    .unwrap();

    let dir = work_dir();
    let sunday = KstTime::from_kst_civil(KstDate::new(2026, 12, 6).unwrap(), TimeOfDay::hms(19, 11, 0).unwrap());
    let reads = Reads::new(&config(dir.path()), Clock::frozen(sunday)).unwrap();
    let h = Harness { app: reads.router(None), reads, dir };
    let friday_header = Header::new(DataKind::MarketOverview, friday, friday_received, friday_received, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(h.shared(), DataKind::MarketOverview, "20261204", "json"), friday_header, body.clone()).unwrap();
    h.refresh().await;

    let (status, index) = h.get("/api/market-overview/index?market=kospi").await;
    assert_eq!(status, 200, "{index}");
    assert_eq!(index["context"]["phase"], "closed");
    assert_eq!(index["context"]["receivedAt"], friday_received);
    let (status, turn) = h.get("/api/market-overview/turnover?market=kospi&period=20").await;
    assert_eq!(status, 200, "{turn}");
    assert_eq!(turn["context"]["phase"], "closed");
    assert_eq!(turn["context"]["receivedAt"], friday_received);

    let holiday_dir = work_dir();
    let monday = KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap());
    let cal = holiday_dir.path().join("calendar");
    std::fs::create_dir_all(&cal).unwrap();
    std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();
    let holiday_reads = Reads::new(&config(holiday_dir.path()), Clock::frozen(monday)).unwrap();
    assert!(!holiday_reads.is_trading_day(monday.kst_date()));
    assert_eq!(holiday_reads.clock_now(), monday);
    let h = Harness { app: holiday_reads.router(None), reads: holiday_reads, dir: holiday_dir };
    write_snapshot_at(data_path(h.shared(), DataKind::MarketOverview, DAY, "json"), header(DataKind::MarketOverview), body).unwrap();
    h.refresh().await;

    let (status, holiday_index) = h.get("/api/market-overview/index?market=kospi").await;
    assert_eq!(status, 200, "{holiday_index}");
    assert_eq!(holiday_index["context"]["phase"], "closed");
    assert_eq!(holiday_index["context"]["receivedAt"], friday_received);
}

#[tokio::test]
async fn shared_reads_uses_hoga_dir_calendar_for_holiday_and_weekend_open_override() {
    let friday = KstDate::new(2026, 11, 6).unwrap();
    let friday_received = KstTime::from_kst_civil(friday, TimeOfDay::hms(19, 59, 47).unwrap()).unix();
    let mut card = index_card("kospi", 2500.0);
    card["context"]["phase"] = json!("afterMarket");
    card["context"]["receivedAt"] = json!(friday_received);
    let overview_body: OverviewBody = serde_json::from_value(json!({
        "kospi": {"index": card, "turnover": [], "flow": []},
        "kosdaq": {"index": index_card("kosdaq", 800.0), "turnover": [], "flow": []}
    }))
    .unwrap();
    let themes_body = shared_data::IntradayThemesBody {
        themes: vec![server::kiwoom_themes::KiwoomTheme {
            code: "100".into(),
            name: "반도체".into(),
            stock_count: 6,
            change_rate: 1.5,
            period_return: 2.0,
            rising: 5,
            falling: 1,
            leaders: vec!["삼성전자".into()],
        }],
        pages: 1,
        complete: true,
        skipped: 0,
    };
    let vi_body = shared_data::ViEventsBody {
        events: vec![shared_data::ViEventRow {
            code: "005930".into(),
            name: "삼성전자".into(),
            market: browser_contract::Market::Kospi,
            direction: browser_contract::ViDirection::Up,
            triggered_at: "14:00:00".into(),
            released_at: None,
            trigger_price: Some(70000),
            static_vi: true,
            dynamic_vi: false,
            dispersion_rate: None,
        }],
    };

    let dir = work_dir();
    let shared_dir = dir.path().join("shared");
    let hoga_dir = dir.path().join("hoga");
    let hoga_cal = hoga_dir.join("calendar");
    std::fs::create_dir_all(&shared_dir).unwrap();
    std::fs::create_dir_all(&hoga_cal).unwrap();
    std::fs::write(hoga_cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();

    let monday = KstTime::from_kst_civil(KstDate::new(2026, 11, 9).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap());
    let cfg = ReadsConfig { shared_dir: shared_dir.clone(), hoga_dir: Some(hoga_dir.clone()), ..config(&shared_dir) };
    let reads = Reads::new(&cfg, Clock::frozen(monday)).unwrap();
    assert!(!reads.is_trading_day(monday.kst_date()));
    let app = reads.router(None);
    let friday_header = |kind| Header::new(kind, friday, friday_received, friday_received, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(&shared_dir, DataKind::MarketOverview, "20261106", "json"), friday_header(DataKind::MarketOverview), overview_body.clone()).unwrap();
    write_snapshot_at(data_path(&shared_dir, DataKind::IntradayThemes, "20261106", "json"), friday_header(DataKind::IntradayThemes), themes_body.clone()).unwrap();
    write_snapshot_at(data_path(&shared_dir, DataKind::ViEvents, "20261106", "json"), friday_header(DataKind::ViEvents), vi_body.clone()).unwrap();
    reads.refresh(&shared_dir).await;

    let ask = |router: Router, uri: &'static str| async move {
        let res = router.oneshot(Request::get(uri).body(Body::empty()).unwrap()).await.unwrap();
        let status = res.status().as_u16();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice::<Value>(&bytes).unwrap())
    };
    let (status, idx) = ask(app.clone(), "/api/market-overview/index?market=kospi").await;
    assert_eq!((status, idx["context"]["phase"].as_str()), (200, Some("closed")), "{idx}");
    let (status, themes) = ask(app.clone(), "/api/market-overview/themes").await;
    assert_eq!((status, themes["phase"].as_str()), (200, Some("closed")), "{themes}");
    let vi_res = app.clone().oneshot(Request::get("/api/market-overview/vi?scope=all").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(vi_res.status().as_u16(), 404);

    std::fs::write(hoga_cal.join("overrides.json"), r#"{"version":1,"days":[{"kind":"open","date":20261107}]}"#).unwrap();
    let saturday = KstTime::from_kst_civil(KstDate::new(2026, 11, 7).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap());
    let open_reads = Reads::new(&cfg, Clock::frozen(saturday)).unwrap();
    assert!(open_reads.is_trading_day(saturday.kst_date()));
    open_reads.refresh(&shared_dir).await;
    let open_app = open_reads.router(None);
    let (status, idx) = ask(open_app.clone(), "/api/market-overview/index?market=kospi").await;
    assert_eq!((status, idx["context"]["phase"].as_str()), (200, Some("regular")), "{idx}");
    let (status, themes) = ask(open_app.clone(), "/api/market-overview/themes").await;
    assert_eq!((status, themes["error"]["code"].as_str()), (404, Some("not_prepared")), "{themes}");
}

#[tokio::test]
async fn shared_reads_premarket_index_clears_investors_for_today_dated_board_without_nxt_and_when_index_failed() {
    let dir = work_dir();
    let monday = KstDate::parse_yyyymmdd(DAY).unwrap();
    let premarket_now = KstTime::from_kst_civil(monday, TimeOfDay::hms(8, 10, 0).unwrap());
    let mon_as_of = premarket_now.unix();
    let reads = Reads::new(&config(dir.path()), Clock::frozen(premarket_now)).unwrap();
    let h = Harness { app: reads.router(None), reads, dir };

    let body: OverviewBody = serde_json::from_value(json!({
        "kospi": {
            "index": {
                "context": {"market": "kospi", "phase": "preMarket", "receivedAt": mon_as_of, "source": "kis"},
                "index": {
                    "status": "ok",
                    "value": {
                        "code": "0001",
                        "name": "코스피",
                        "level": 2705.38,
                        "changeRate": -0.67,
                        "breadth": {"rising": 410, "flat": 52, "falling": 498, "upperLimit": 3, "lowerLimit": 0},
                        "tradeValueEok": 134859.76,
                        "volatility": null
                    }
                },
                "investors": {
                    "status": "ok",
                    "value": {"individualEok": -8787, "foreignEok": 6473, "institutionEok": 1893}
                }
            },
            "turnover": [],
            "flow": []
        },
        "kosdaq": {
            "index": {
                "context": {"market": "kosdaq", "phase": "preMarket", "receivedAt": mon_as_of, "source": "kis"},
                "index": {
                    "status": "failed",
                    "error": {"code": "kiwoom_unavailable", "message": "지연", "reason": null, "retryAt": null, "manualActionRequired": false, "linkClosure": "not_closed"}
                },
                "investors": {
                    "status": "ok",
                    "value": {"individualEok": -100, "foreignEok": 60, "institutionEok": 40}
                }
            },
            "turnover": [],
            "flow": []
        }
    }))
    .unwrap();
    let board_header = Header::new(
        DataKind::MarketOverview,
        monday,
        mon_as_of,
        mon_as_of,
        vec![SourceKey { key_name: "kis-01".into(), broker: Broker::Kis }],
    );
    write_snapshot_at(data_path(h.shared(), DataKind::MarketOverview, DAY, "json"), board_header, body).unwrap();
    h.refresh().await;

    let (status, kospi) = h.get("/api/market-overview/index?market=kospi").await;
    assert_eq!(status, 200, "{kospi}");
    assert_eq!(kospi["context"]["phase"], "preMarket");
    assert_eq!(kospi["investors"], json!({"status": "ok", "value": null}), "{kospi}");

    let (status, kosdaq) = h.get("/api/market-overview/index?market=kosdaq").await;
    assert_eq!(status, 200, "{kosdaq}");
    assert_eq!(kosdaq["context"]["phase"], "preMarket");
    assert_eq!(kosdaq["index"]["status"], "failed");
    assert_eq!(kosdaq["investors"], json!({"status": "ok", "value": null}), "{kosdaq}");
}

#[tokio::test]
async fn shared_reads_regular_derived_filters_0859_premarket_boards_until_regular_board_arrives() {
    let dir = work_dir();
    let monday = KstDate::parse_yyyymmdd(DAY).unwrap();
    let regular_open = KstTime::from_kst_civil(monday, TimeOfDay::hms(9, 0, 2).unwrap());
    let pre_as_of = KstTime::from_kst_civil(monday, TimeOfDay::hms(8, 59, 30).unwrap()).unix();
    let reads = Reads::new(&config(dir.path()), Clock::frozen(regular_open)).unwrap();
    let h = Harness { app: reads.router(None), reads, dir };

    write_symbols(h.shared());
    let pre_header = |kind| Header::new(kind, monday, pre_as_of, pre_as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    let pre_row = |code: &str, current: u64, base: u64, traded_million: u64| shared_data::SnapshotRow {
        code: code.into(),
        day: DAY.into(),
        current_won: current,
        base_won: base,
        open_won: base,
        high_won: current.max(base),
        low_won: current.min(base),
        volume: 100,
        traded_million_won: traded_million,
        traded_at: Some(pre_as_of),
    };
    write_snapshot_at(
        data_path(h.shared(), DataKind::SnapshotCombined, DAY, "json"),
        pre_header(DataKind::SnapshotCombined),
        shared_data::SnapshotBody {
            closing: false,
            requested: 1,
            missing: 0,
            stocks: vec![pre_row("005930", 72_000, 70_000, 400)],
            indices: vec![shared_data::IndexRow { code: "001".into(), name: "코스피".into(), level: 2650.0, change_rate: 1.5, trade_million_won: 0 }],
        },
    )
    .unwrap();
    write_snapshot_at(
        data_path(h.shared(), DataKind::SnapshotKrx, DAY, "json"),
        pre_header(DataKind::SnapshotKrx),
        shared_data::SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![pre_row("005930", 70_000, 70_000, 0)], indices: Vec::new() },
    )
    .unwrap();
    write_snapshot_at(
        data_path(h.shared(), DataKind::SnapshotNxt, DAY, "json"),
        pre_header(DataKind::SnapshotNxt),
        shared_data::SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![pre_row("005930", 72_000, 70_000, 400)], indices: Vec::new() },
    )
    .unwrap();
    h.refresh().await;

    let (status, body) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["phase"], "regular");
    assert_eq!(body["venueShare"]["status"], "failed", "{body}");
    assert_eq!(body["histogram"]["status"], "failed", "{body}");
}

#[tokio::test]
async fn shared_reads_serves_krx_close_via_regular_close_without_minute_bars() {
    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    assert!(not_prepared(&h.get("/api/symbols/005930/krx-close").await));
    write_symbols(h.shared());
    h.refresh().await;

    let (status, body) = h.get("/api/symbols/005930/krx-close").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body, json!({"symbol": "005930", "date": "2026-11-09", "price": 171_700.0}));
    assert_eq!(broker.calls(), vec![(domain::Period::Day, "krx-close 005930 2026-11-09".to_owned(), None)]);

    let (status, empty) = h.get("/api/symbols/000660/krx-close").await;
    assert_eq!((status, empty), (200, json!({"symbol": "000660", "date": null, "price": null})));

    let before = broker.calls().len();
    assert_eq!(h.get("/api/symbols/999999/krx-close").await.1["error"]["code"], "unknown_symbol");
    assert_eq!(h.get("/api/symbols/IDX:001/krx-close").await.1["error"]["code"], "bad_request");
    assert_eq!(broker.calls().len(), before);
}

#[tokio::test]
async fn stored_logos_are_answered_together_and_symbols_without_one_are_left_out() {
    let h = Harness::start();
    let path = "/api/symbol-logos?symbols=005930,005935,000660,005930";
    assert_eq!(h.get(path).await, (200, json!([])));
    let files = h.shared().join("symbol-logos/files");
    std::fs::create_dir_all(&files).unwrap();
    std::fs::write(files.join("005930.svg"), "<svg/>").unwrap();
    assert_eq!(h.get(path).await, (200, json!([{"symbol": "005930", "svg": "<svg/>"}, {"symbol": "005935", "svg": "<svg/>"}])));
    std::fs::write(h.shared().join("symbol-logos/hidden.txt"), "005930\n").unwrap();
    assert_eq!(h.get(path).await, (200, json!([])));
}

#[tokio::test]
async fn a_logo_request_takes_only_stock_codes_and_at_most_a_hundred() {
    let h = Harness::start();
    for symbols in ["..%2F..%2Fsecret", "IDX:001", "005930,", "00593"] {
        assert_eq!(h.get(&format!("/api/symbol-logos?symbols={symbols}")).await.1["error"]["code"], "bad_request", "{symbols}");
    }
    let codes = |count: usize| (0..count).map(|number| format!("{number:06}")).collect::<Vec<_>>().join(",");
    assert_eq!(h.get(&format!("/api/symbol-logos?symbols={}", codes(100))).await.0, 200);
    assert_eq!(h.get(&format!("/api/symbol-logos?symbols={}", codes(101))).await.0, 400);
}

fn snapshot_tree(root: &Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
    files_under(root)
        .into_iter()
        .map(|path| {
            let rel = path.strip_prefix(root).unwrap().to_owned();
            let bytes = std::fs::read(&path).unwrap();
            (rel, bytes)
        })
        .collect()
}

fn write_shared_sample_day(shared_dir: &Path, day_yyyymmdd: &str, samples: &[shared_data::Sample]) {
    let folder = shared_dir.join(shared_data::SAMPLES_FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    let lines: String = samples.iter().map(|sample| format!("{}\n", serde_json::to_string(sample).unwrap())).collect();
    std::fs::write(folder.join(format!("{day_yyyymmdd}.jsonl")), lines).unwrap();
}

#[tokio::test]
async fn holiday_intraday_flow_falls_back_to_previous_market_samples_without_writing_to_disk() {
    let fri_kospi_at = at("20261106", 15, 20).unix();
    let fri_kosdaq_at = at("20261106", 15, 20).unix();
    let fri_samples = vec![
        shared_data::Sample {
            at: fri_kospi_at,
            received_at: fri_kospi_at + 1,
            market: browser_contract::Market::Kospi,
            value: shared_data::SampleValue::Investors { individual_eok: -420, foreign_eok: 400, institution_eok: 20, institution_detail: None },
        },
        shared_data::Sample {
            at: fri_kosdaq_at,
            received_at: fri_kosdaq_at + 2,
            market: browser_contract::Market::Kosdaq,
            value: shared_data::SampleValue::Investors { individual_eok: -60, foreign_eok: 45, institution_eok: 15, institution_detail: None },
        },
    ];

    {
        let dir = work_dir();
        let sat_noon = KstTime::from_kst_civil(KstDate::new(2026, 11, 7).unwrap(), TimeOfDay::hms(12, 0, 0).unwrap());
        let reads = Reads::new(&config(dir.path()), Clock::frozen(sat_noon)).unwrap();
        let h = Harness { app: reads.router(None), reads, dir };

        write_shared_sample_day(h.shared(), "20261106", &fri_samples);
        let before = snapshot_tree(h.shared());

        h.refresh().await;

        let (kospi_status, kospi) = h.get("/api/market-overview/flow/intraday?market=kospi").await;
        assert_eq!(kospi_status, 200, "{kospi}");
        assert_eq!(kospi["day"], "2026-11-06", "{kospi}");
        assert_eq!(kospi["snapshotDay"], "2026-11-06", "{kospi}");
        assert_eq!(kospi["context"]["phase"], "closed", "{kospi}");
        assert_eq!(
            kospi["points"],
            json!([{"at": fri_kospi_at, "individualEok": -420, "foreignEok": 400, "institutionEok": 20, "programEok": null}]),
            "{kospi}"
        );

        let (kosdaq_status, kosdaq) = h.get("/api/market-overview/flow/intraday?market=kosdaq").await;
        assert_eq!(kosdaq_status, 200, "{kosdaq}");
        assert_eq!(kosdaq["day"], "2026-11-06", "{kosdaq}");
        assert_eq!(kosdaq["snapshotDay"], "2026-11-06", "{kosdaq}");
        assert_eq!(kosdaq["context"]["phase"], "closed", "{kosdaq}");
        assert_eq!(
            kosdaq["points"],
            json!([{"at": fri_kosdaq_at, "individualEok": -60, "foreignEok": 45, "institutionEok": 15, "programEok": null}]),
            "{kosdaq}"
        );

        assert_eq!(snapshot_tree(h.shared()), before);
    }

    {
        let dir = work_dir();
        let mon_0845 = KstTime::from_kst_civil(KstDate::new(2026, 11, 9).unwrap(), TimeOfDay::hms(8, 45, 0).unwrap());
        let reads = Reads::new(&config(dir.path()), Clock::frozen(mon_0845)).unwrap();
        let h = Harness { app: reads.router(None), reads, dir };

        write_shared_sample_day(h.shared(), "20261106", &fri_samples);
        write_shared_sample_day(
            h.shared(),
            "20261109",
            &[shared_data::Sample {
                at: mon_0845.unix(),
                received_at: mon_0845.unix(),
                market: browser_contract::Market::Kospi,
                value: shared_data::SampleValue::Futures {
                    index: browser_contract::IndexFutures::Kospi200,
                    individual_million_won: -10_000,
                    foreign_million_won: 20_000,
                    institution_million_won: -10_000,
                    individual_contracts: None,
                    foreign_contracts: None,
                    institution_contracts: None,
                },
            }],
        );
        let before = snapshot_tree(h.shared());

        h.refresh().await;

        let (kosdaq_status, kosdaq) = h.get("/api/market-overview/flow/intraday?market=kosdaq").await;
        assert_eq!(kosdaq_status, 200, "{kosdaq}");
        assert_eq!(kosdaq["day"], "2026-11-09", "{kosdaq}");
        assert!(kosdaq.get("snapshotDay").is_none(), "{kosdaq}");
        assert_eq!(kosdaq["points"], json!([]), "{kosdaq}");

        assert_eq!(snapshot_tree(h.shared()), before);
    }
}

#[tokio::test]
async fn news_routes_are_absent_without_query_or_market_and_reject_or_report_unprepared_without_news_pages() {
    let bare = Harness::start();
    for path in [
        "/api/news?date=2026-11-09",
        "/api/news/article?date=2026-11-09&seq=0001&pressCode=24&categoryCode=02",
    ] {
        let answer = bare.get(path).await;
        assert_eq!(answer.0, 404, "{path}: {answer:?}");
        assert!(!not_prepared(&answer), "{path}: {answer:?}");
    }

    let broker = FakeBroker::with(Vec::new());
    let h = with_broker(broker.clone());
    for bad in [
        "/api/news",
        "/api/news?date=20261109",
        "/api/news?date=2026-11-09&symbol=",
        "/api/news?date=2026-11-09&symbol=IDX:001",
        "/api/news/article?date=2026-11-09&seq=0001&pressCode=24",
        "/api/news/article?date=2026-11-09&seq=00:01&pressCode=24&categoryCode=02",
    ] {
        let (status, body) = h.get(bad).await;
        assert_eq!((status, body["error"]["code"].as_str()), (400, Some("bad_request")), "{bad}: {body}");
    }
    for valid in [
        "/api/news?date=2026-11-09",
        "/api/news?date=2026-11-09&symbol=005930",
        "/api/news/article?date=2026-11-09&seq=0001&pressCode=24&categoryCode=02",
    ] {
        let answer = h.get(valid).await;
        assert!(not_prepared(&answer), "{valid}: {answer:?}");
    }
    assert!(broker.calls().is_empty(), "{:?}", broker.calls());
}

#[tokio::test]
async fn news_routes_forward_to_the_query_socket_without_holding_a_kiwoom_key() {
    let query = fake_query();
    let h = with_query(&query.socket, 100, 100);
    let list_path = "/api/news?date=2026-11-09&symbol=005930&cursor=0:NEXT-1";
    let article_path = "/api/news/article?date=2026-11-09&seq=0001&pressCode=24&categoryCode=02";
    let (list_status, list_body) = h.get(list_path).await;
    assert_eq!((list_status, list_body["echo"].as_str()), (200, Some(list_path)));
    let (article_status, article_body) = h.get(article_path).await;
    assert_eq!((article_status, article_body["echo"].as_str()), (200, Some(article_path)));
    assert_eq!(query.asked.lock().unwrap().as_slice(), [list_path, article_path]);
}
