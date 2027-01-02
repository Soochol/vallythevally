use crate::common;

use std::time::Duration;

use common::{Harness, Options};
use domain::{KstDate, KstTime, TimeOfDay};
use shared_data::{Broker, DataKind, Header, ListedRow, SourceKey, SymbolsBody, data_path, write_snapshot_at};
use shared_reads::{Reads, ReadsConfig};

const DAY: &str = "20261109";

fn listed(code: &str, name: &str) -> ListedRow {
    ListedRow { code: code.into(), name: name.into(), market_code: "0".into(), company_class_name: String::new(), nxt_enable: "Y".into(), reg_day: "19750611".into(), audit_info: "정상".into(), state: String::new(), list_count: "1000".into() }
}

async fn found_headers_no_store(browser: &mut common::Browser, base: &str) -> Option<String> {
    let response = browser.get(&format!("{base}/api/symbols/005930")).await;
    response.headers().get("cache-control").and_then(|value| value.to_str().ok()).map(str::to_owned)
}

#[tokio::test]
async fn shared_reads_answer_only_a_signed_in_session_and_keep_the_legacy_error_shape() {
    let dir = tempfile::Builder::new().prefix("api-shared-reads").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let header = Header::new(DataKind::Symbols, KstDate::parse_yyyymmdd(DAY).unwrap(), 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![listed("005930", "삼성전자")] }).unwrap();
    let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(dir.path()).await;
    let harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;

    let mut stranger = harness.browser();
    for path in [
        "/api/symbols/005930/quote-totals",
        "/api/symbols/005930/quote-depth",
        "/api/quotes?symbols=005930",
        "/api/heatmap/board",
        "/api/move-reasons?direction=up&limit=5",
    ] {
        assert_eq!(stranger.get(&format!("{}{path}", harness.base)).await.status(), 401, "{path}");
    }

    let move_reasons_dir = dir.path().join("move-reasons");
    std::fs::create_dir_all(&move_reasons_dir).unwrap();
    let opened_at = KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(9, 30, 0).unwrap()).unix();
    let line = serde_json::json!({
        "event": "reason_opened",
        "at": opened_at,
        "code": "005930",
        "name": "삼성전자",
        "direction": "up",
        "kind": "news",
        "change_pct": 5.2,
        "traded_million_won": 2500,
        "detail": {
            "detail_type": "news",
            "reason": "HBM 공급 계약",
            "press": "이데일리",
            "article_time": "09:29:00",
            "article_id": "a1",
            "article_title": "[특징주] 삼성전자, HBM 공급 계약",
            "source_kind": "featured_article",
        },
    });
    std::fs::write(move_reasons_dir.join(format!("{DAY}.jsonl")), format!("{line}\n")).unwrap();

    let mut alice = harness.login("google", "alice").await;
    let move_list = alice.get(&format!("{}/api/move-reasons?direction=up&limit=5", harness.base)).await;
    assert_eq!(move_list.status(), 200);
    let move_list_body: serde_json::Value = move_list.json().await.unwrap();
    assert_eq!(
        move_list_body,
        serde_json::json!({
            "direction": "up",
            "items": [{
                "symbol": "005930",
                "name": "삼성전자",
                "direction": "up",
                "changePct": 5.2,
                "changePctAt": opened_at,
                "since": opened_at,
                "tradedMillionWon": 2500,
                "primary": {
                    "kind": "news",
                    "reason": "HBM 공급 계약",
                    "press": "이데일리",
                    "articleTime": "09:29:00",
                    "articleTitle": "[특징주] 삼성전자, HBM 공급 계약",
                },
            }],
        })
    );
    let found = alice.get(&format!("{}/api/symbols/005930", harness.base)).await;
    assert_eq!(found.status(), 200);
    let body: serde_json::Value = found.json().await.unwrap();
    assert_eq!(body["name"], "삼성전자");
    let unknown: serde_json::Value = alice.get(&format!("{}/api/symbols/999999", harness.base)).await.json().await.unwrap();
    assert_eq!(unknown["error"]["code"], "unknown_symbol");
    assert_eq!(found_headers_no_store(&mut alice, &harness.base).await, Some("no-store".to_owned()));
    let wrong_method = alice.get(&format!("{}/api/rankings", harness.base)).await;
    assert_eq!(wrong_method.status(), 405);
    let wrong_method: serde_json::Value = wrong_method.json().await.unwrap();
    assert_eq!(wrong_method["error"]["code"], "method_not_allowed");
    assert_eq!(alice.get(&format!("{}/api/screener/status", harness.base)).await.status(), 404);
    assert_eq!(alice.get(&format!("{}/v1/session", harness.base)).await.status(), 200);
}

#[tokio::test]
async fn the_heatmap_board_reads_each_accounts_own_theme_document() {
    let dir = tempfile::Builder::new().prefix("api-heatmap").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let header = Header::new(DataKind::Symbols, KstDate::parse_yyyymmdd(DAY).unwrap(), 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![listed("005930", "삼성전자")] }).unwrap();
    let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(dir.path()).await;
    let harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;

    let mut alice = harness.login("google", "alice").await;
    let themes = serde_json::json!({"readVersion": 0, "body": {"revision": 1, "themes": [{"id": "t1", "name": "반도체", "symbols": ["005930"]}]}});
    let saved = alice.send(reqwest::Method::PUT, "/v1/documents/heatmap_themes/main", &themes.to_string()).await;
    assert_eq!(saved.status(), 200);
    let board: serde_json::Value = alice.get(&format!("{}/api/heatmap/board", harness.base)).await.json().await.unwrap();
    assert_eq!(board["themes"][0]["name"], "반도체", "{board}");

    let mut bob = harness.login("naver", "bob").await;
    let board: serde_json::Value = bob.get(&format!("{}/api/heatmap/board", harness.base)).await.json().await.unwrap();
    assert_eq!(board["themes"], serde_json::json!([]), "다른 계정의 테마는 보이지 않는다: {board}");

    let published = vec![contract::heatmap_catalog::CatalogTheme { id: "c1".into(), name: "추천 반도체".into(), symbols: vec![contract::SymbolCode::parse("005930").unwrap()] }];
    harness.store.publish_heatmap_catalog(0, published, None, Vec::new(), api::store::CatalogPublisher::Cli, 1).await.unwrap();
    let board: serde_json::Value = harness.browser().get(&format!("{}/api/heatmap/board?source=recommended", harness.base)).await.json().await.unwrap();
    assert_eq!((&board["source"], &board["revision"], &board["themes"][0]["name"]), (&serde_json::json!("recommended"), &serde_json::json!(1), &serde_json::json!("추천 반도체")), "{board}");
}

#[tokio::test]
async fn operator_key_reads_are_limited_per_account_and_say_when_to_ask_again() {
    use api::clock::Clock;
    use api::read_limit::{OPERATOR_READ_BURST, OPERATOR_READS_PER_SEC};
    let dir = tempfile::Builder::new().prefix("api-read-limit").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let header = Header::new(DataKind::Symbols, KstDate::parse_yyyymmdd(DAY).unwrap(), 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![listed("005930", "삼성전자")] }).unwrap();
    let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(dir.path()).await;
    let harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;
    let quotes = format!("{}/api/quotes?symbols=005930", harness.base);

    let mut alice = harness.login("google", "alice").await;
    for _ in 0..OPERATOR_READ_BURST {
        assert_ne!(alice.get(&quotes).await.status(), 429);
    }
    let limited = alice.get(&quotes).await;
    assert_eq!(limited.status(), 429);
    assert_eq!(limited.headers().get("retry-after").and_then(|value| value.to_str().ok()), Some("1"));
    assert_eq!(limited.headers().get("cache-control").and_then(|value| value.to_str().ok()), Some("no-store"));
    let body: serde_json::Value = limited.json().await.unwrap();
    let now_secs = harness.clock.now_secs();
    assert_eq!((body["error"]["code"].as_str(), body["error"]["reason"].as_str()), (Some("kiwoom_unavailable"), Some("account_read_limit")));
    assert_eq!(body["error"]["retryAt"].as_i64(), Some(now_secs + 1));
    assert_eq!(alice.get(&format!("{}/api/symbols/005930", harness.base)).await.status(), 200, "파일 읽기는 따로 센다");

    let mut bob = harness.login("naver", "bob").await;
    assert_ne!(bob.get(&quotes).await.status(), 429, "다른 계정의 몫은 그대로다");

    harness.clock.advance_ms(1000);
    for _ in 0..OPERATOR_READS_PER_SEC {
        assert_ne!(alice.get(&quotes).await.status(), 429);
    }
    assert_eq!(alice.get(&quotes).await.status(), 429);
}

#[tokio::test]
async fn server_mode_is_public_beside_signed_in_shared_reads_while_screener_status_stays_protected() {
    let dir = tempfile::Builder::new().prefix("api-server-mode-reads").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let header = Header::new(DataKind::Symbols, KstDate::parse_yyyymmdd(DAY).unwrap(), 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![listed("005930", "삼성전자")] }).unwrap();
    let operator = server::shared_reads::ScreenerStore::open(&dir.path().join("operator.duckdb")).unwrap();
    let screener_copy = dir.path().join("screener-copy.duckdb");
    operator.export_copy(&screener_copy).unwrap();
    let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: Some(screener_copy), snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(dir.path()).await;
    let harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;

    let mut stranger = harness.browser();
    let mode = stranger.get(&format!("{}/api/server-mode", harness.base)).await;
    assert_eq!(mode.status(), 200);
    assert_eq!(mode.headers().get("cache-control").and_then(|value| value.to_str().ok()), Some("no-store"));
    let body: serde_json::Value = mode.json().await.unwrap();
    assert_eq!(body, serde_json::json!({ "mode": "public", "marketClosedToday": false }));
    assert_eq!(stranger.get(&format!("{}/api/screener/status", harness.base)).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/api/symbols/005930/quote-totals", harness.base)).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/api/symbols/005930/quote-depth", harness.base)).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/api/quotes?symbols=005930", harness.base)).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/api/heatmap/board", harness.base)).await.status(), 401);
    assert_eq!(stranger.post("/api/backtest/run", "{}").await.status(), 401);
    assert_eq!(stranger.post("/api/patterns/similar", SIMILAR_BODY).await.status(), 401);

    let mut alice = harness.login("google", "alice").await;
    let signed_in_mode = alice.get(&format!("{}/api/server-mode", harness.base)).await;
    assert_eq!(signed_in_mode.status(), 200);
    assert_eq!(signed_in_mode.json::<serde_json::Value>().await.unwrap(), serde_json::json!({ "mode": "public", "marketClosedToday": false }));
    assert_eq!(alice.get(&format!("{}/api/screener/status", harness.base)).await.status(), 200);
}

#[tokio::test]
async fn server_mode_reports_closed_on_weekend_without_reads_and_respects_hoga_dir_calendar() {
    let harness = Harness::start().await;
    let mut browser = harness.browser();
    assert_eq!(
        browser.get(&format!("{}/api/server-mode", harness.base)).await.json::<serde_json::Value>().await.unwrap(),
        serde_json::json!({ "mode": "public", "marketClosedToday": false }),
    );
    harness.clock.advance_ms(86_400 * 1000);
    assert_eq!(
        browser.get(&format!("{}/api/server-mode", harness.base)).await.json::<serde_json::Value>().await.unwrap(),
        serde_json::json!({ "mode": "public", "marketClosedToday": true }),
    );
    harness.clock.advance_ms(86_400 * 1000);
    assert_eq!(
        browser.get(&format!("{}/api/server-mode", harness.base)).await.json::<serde_json::Value>().await.unwrap(),
        serde_json::json!({ "mode": "public", "marketClosedToday": true }),
    );

    let dir = tempfile::Builder::new().prefix("api-hoga-calendar").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let shared_dir = dir.path().join("shared");
    let hoga_dir = dir.path().join("hoga");
    let cal_dir = hoga_dir.join("calendar");
    std::fs::create_dir_all(&shared_dir).unwrap();
    std::fs::create_dir_all(&cal_dir).unwrap();
    std::fs::write(cal_dir.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();
    let config = ReadsConfig { shared_dir, poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: Some(hoga_dir), archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    let holiday_harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;
    let mut stranger = holiday_harness.browser();
    assert_eq!(
        stranger.get(&format!("{}/api/server-mode", holiday_harness.base)).await.json::<serde_json::Value>().await.unwrap(),
        serde_json::json!({ "mode": "public", "marketClosedToday": true, "closedDays": ["20261109"] }),
    );

    std::fs::write(cal_dir.join("overrides.json"), r#"{"version":1,"days":[{"kind":"open","date":20261107}]}"#).unwrap();
    let saturday = KstDate::new(2026, 11, 7).unwrap();
    let open_config = ReadsConfig {
        shared_dir: dir.path().join("shared"),
        poll: Duration::from_secs(1),
        financial_db: None,
        screener_db: None,
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: Some(dir.path().join("hoga")),
        archive_dir: None,
        query: None,
        latest_reuse: Duration::ZERO,
    };
    let open_reads = Reads::new(&open_config, market_time::Clock::frozen(KstTime::from_kst_civil(saturday, TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    let open_harness = Harness::start_with(Options { reads: Some(open_reads), ..Options::default() }).await;
    let mut weekend_browser = open_harness.browser();
    assert_eq!(
        weekend_browser.get(&format!("{}/api/server-mode", open_harness.base)).await.json::<serde_json::Value>().await.unwrap(),
        serde_json::json!({ "mode": "public", "marketClosedToday": false, "closedDays": ["20261109"], "openOverrides": ["20261107"] }),
    );
}

fn reads_with_screener_copy(dir: &std::path::Path) -> std::sync::Arc<Reads> {
    let operator = server::shared_reads::ScreenerStore::open(&dir.join("operator.duckdb")).unwrap();
    let screener_copy = dir.join("screener-copy.duckdb");
    operator.export_copy(&screener_copy).unwrap();
    let config = ReadsConfig { shared_dir: dir.to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: Some(screener_copy), snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap()
}

#[tokio::test]
async fn backtest_routes_need_a_signed_in_session() {
    let dir = tempfile::Builder::new().prefix("api-backtest-auth").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let harness = Harness::start_with(Options { reads: Some(reads_with_screener_copy(dir.path())), ..Options::default() }).await;
    let mut stranger = harness.browser();
    for path in ["run", "verdict", "candidates", "trace", "sweep", "from-screen"] {
        assert_eq!(stranger.post(&format!("/api/backtest/{path}"), "{}").await.status(), 401, "{path}");
    }
    assert_eq!(stranger.get(&format!("{}/api/backtest/vi?code=005930&from=2026-11-02&to=2026-11-09", harness.base)).await.status(), 401);
    let mut alice = harness.login("google", "alice").await;
    assert_eq!(alice.post("/api/backtest/from-screen", &serde_json::json!({"id": "S1", "name": "시험", "markets": [], "exclude": [], "conditions": []}).to_string()).await.status(), 200);
    assert_eq!(alice.post("/api/screener/condition-code", &serde_json::json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "close", "n": 20}).to_string()).await.status(), 200);
    assert_eq!(alice.get(&format!("{}/api/backtest/vi?code=005930&from=2026-11-02&to=2026-11-09", harness.base)).await.status(), 200);
}

#[tokio::test]
async fn backtest_runs_and_sweeps_have_their_own_per_account_limits_that_leave_other_reads_alone() {
    use api::read_limit::{BACKTEST_RUN_BURST, BACKTEST_SWEEP_BURST};
    let dir = tempfile::Builder::new().prefix("api-backtest-limit").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let harness = Harness::start_with(Options { reads: Some(reads_with_screener_copy(dir.path())), ..Options::default() }).await;
    let source = serde_json::json!({"source": "buy(when=close > open)\n", "params": []}).to_string();

    let mut alice = harness.login("google", "alice").await;
    for _ in 0..BACKTEST_RUN_BURST {
        assert_ne!(alice.post("/api/backtest/run", &source).await.status(), 429);
    }
    let limited = alice.post("/api/backtest/run", &source).await;
    assert_eq!(limited.status(), 429);
    assert!(limited.headers().get("retry-after").and_then(|value| value.to_str().ok()).and_then(|value| value.parse::<i64>().ok()).is_some_and(|wait| wait >= 1));
    let body: serde_json::Value = limited.json().await.unwrap();
    assert_eq!((body["error"]["reason"].as_str(), body["error"]["retryAt"].as_i64().is_some()), (Some("rate_limited"), true));
    assert_eq!(alice.post("/api/backtest/verdict", &source).await.status(), 429, "실행·판정·후보·타점은 한 몫이다");
    assert_eq!(alice.post("/api/backtest/timing", &source).await.status(), 429, "사고파는 때도 같은 몫이다");
    assert_ne!(alice.post("/api/backtest/sweep", &serde_json::json!({"source": "n = param(5, 3, 9)\nbuy(when=close > n)\n", "x": 0}).to_string()).await.status(), 429, "스윕은 따로 센다");
    assert_eq!(alice.post("/api/backtest/from-screen", "{}").await.status(), 400, "한도에 걸리지 않는 읽기는 그대로 들어간다");
    assert_eq!(alice.get(&format!("{}/api/symbols/005930", harness.base)).await.status(), 404);

    for _ in 1..BACKTEST_SWEEP_BURST {
        assert_ne!(alice.post("/api/backtest/sweep", "{}").await.status(), 429);
    }
    assert_eq!(alice.post("/api/backtest/sweep", "{}").await.status(), 429);

    let mut bob = harness.login("naver", "bob").await;
    assert_ne!(bob.post("/api/backtest/run", &source).await.status(), 429, "다른 계정의 몫은 그대로다");

    harness.clock.advance_ms(60_000);
    assert_ne!(alice.post("/api/backtest/run", &source).await.status(), 429, "시간이 지나면 다시 받는다");
}

const SIMILAR_BODY: &str = r#"{"ref":{"kind":"bars","code":"005930","start":"2026-11-02","end":"2026-11-06"}}"#;

async fn harness_with_screener(prefix: &str) -> (Harness, tempfile::TempDir) {
    let dir = tempfile::Builder::new().prefix(prefix).tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let header = Header::new(DataKind::Symbols, KstDate::parse_yyyymmdd(DAY).unwrap(), 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![listed("005930", "삼성전자")] }).unwrap();
    let operator = server::shared_reads::ScreenerStore::open(&dir.path().join("operator.duckdb")).unwrap();
    let screener_copy = dir.path().join("screener-copy.duckdb");
    operator.export_copy(&screener_copy).unwrap();
    let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: Some(screener_copy), snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(dir.path()).await;
    (Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await, dir)
}

#[tokio::test]
async fn similar_pattern_search_is_mounted_for_signed_in_accounts_only() {
    let (harness, _dir) = harness_with_screener("api-similar-mount").await;

    let mut stranger = harness.browser();
    let refused = stranger.send(reqwest::Method::POST, "/api/patterns/similar", SIMILAR_BODY).await;
    assert_eq!(refused.status(), 401);

    let mut alice = harness.login("google", "alice").await;
    let unreadable = alice.send(reqwest::Method::POST, "/api/patterns/similar", "{}").await;
    assert_eq!(unreadable.status(), 400, "라우트가 있어 본문 검사까지 닿는다");
    let empty_store = alice.send(reqwest::Method::POST, "/api/patterns/similar", SIMILAR_BODY).await;
    assert_ne!(empty_store.status(), 404);
    let body: serde_json::Value = empty_store.json().await.unwrap();
    assert_eq!(body["error"]["code"], "screener_not_ready", "{body}");
    assert_eq!(alice.get(&format!("{}/api/patterns/similar", harness.base)).await.status(), 405);
}

#[tokio::test]
async fn similar_pattern_searches_are_limited_per_account_apart_from_other_shared_reads() {
    use api::clock::Clock;
    use api::read_limit::{PATTERN_SEARCH_BURST, PATTERN_SEARCHES_PER_MIN};
    let (harness, _dir) = harness_with_screener("api-similar-limit").await;
    let mut alice = harness.login("google", "alice").await;
    for _ in 0..PATTERN_SEARCH_BURST {
        assert_ne!(alice.send(reqwest::Method::POST, "/api/patterns/similar", SIMILAR_BODY).await.status(), 429);
    }
    let limited = alice.send(reqwest::Method::POST, "/api/patterns/similar", SIMILAR_BODY).await;
    assert_eq!(limited.status(), 429);
    let wait_secs = 60 / PATTERN_SEARCHES_PER_MIN + i64::from(60 % PATTERN_SEARCHES_PER_MIN != 0);
    assert_eq!(limited.headers().get("retry-after").and_then(|value| value.to_str().ok()), Some(wait_secs.to_string().as_str()));
    let body: serde_json::Value = limited.json().await.unwrap();
    assert_eq!((body["error"]["code"].as_str(), body["error"]["reason"].as_str()), (Some("kiwoom_unavailable"), Some("rate_limited")));
    assert_eq!(body["error"]["retryAt"].as_i64(), Some(harness.clock.now_secs() + wait_secs));
    assert_eq!(alice.get(&format!("{}/api/symbols/005930", harness.base)).await.status(), 200, "다른 공용 읽기는 따로 센다");

    let mut bob = harness.login("naver", "bob").await;
    assert_ne!(bob.send(reqwest::Method::POST, "/api/patterns/similar", SIMILAR_BODY).await.status(), 429, "다른 계정의 몫은 그대로다");

    harness.clock.advance_ms(60_000 / PATTERN_SEARCHES_PER_MIN);
    assert_ne!(alice.send(reqwest::Method::POST, "/api/patterns/similar", SIMILAR_BODY).await.status(), 429);
    assert_eq!(alice.send(reqwest::Method::POST, "/api/patterns/similar", SIMILAR_BODY).await.status(), 429);
}

#[tokio::test]
async fn public_home_reads_answer_unauthenticated_visitors_with_per_ip_limits() {
    use api::admission::GuardSettings;
    use axum::Router;
    use axum::http::HeaderName;
    use browser_contract::{Excludes, Ranking, RankingMarket, Venue};
    use serde_json::json;
    use shared_data::{ConditionEntry, ConditionState, OverviewBody, RankingsPartBody, ReceivedRanking, SharedRankingRow, condition_key, part_path};
    use shared_reads::QuerySettings;

    let shared = tempfile::Builder::new().prefix("api-public-home").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let sockets = tempfile::Builder::new().prefix("ph").tempdir_in("/tmp").unwrap();
    let socket = sockets.path().join("q.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let fake_query = Router::new().fallback(|| async { axum::Json(json!({ "ok": true })) });
    tokio::spawn(async move { axum::serve(listener, fake_query).await.unwrap() });

    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let received_at = KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap()).unix();
    let mk_header = |kind| Header::new(kind, day, received_at, received_at, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);

    write_snapshot_at(data_path(shared.path(), DataKind::Symbols, DAY, "json"), mk_header(DataKind::Symbols), SymbolsBody { rows: vec![listed("005930", "삼성전자")] }).unwrap();

    let ranking = Ranking::TradeAmount { market: RankingMarket::All, venue: Venue::Combined, excludes: Excludes { etf_etn: false, preferred: false }, exclude_managed: false };
    let ranking_row: SharedRankingRow = serde_json::from_value(json!({"code": "005930", "name": "삼성전자", "price": 70000, "changeRate": 1.2, "figures": {"kind": "tradeAmount", "tradeAmount": 100, "volume": 50, "placesGained": null}})).unwrap();
    let ranking_entry = ConditionEntry {
        key: condition_key(&ranking),
        state: ConditionState::Ready,
        last: Some(ReceivedRanking { rows: vec![ranking_row], pages: 1, end: true, limited: false, received_at, broker: Broker::Kiwoom, page_rows: vec![1] }),
    };
    write_snapshot_at(part_path(shared.path(), DAY, "rest-01"), mk_header(DataKind::Rankings), RankingsPartBody { period_secs: 10, pages: 5, conditions: vec![ranking_entry] }).unwrap();

    let ctx = json!({"market": "kospi", "phase": "regular", "receivedAt": received_at, "source": "kiwoom"});
    let overview: OverviewBody = serde_json::from_value(json!({
        "kospi": {
            "index": {"context": ctx, "index": {"status": "ok", "value": {"code": "001", "name": "종합", "level": 2500.0, "changeRate": 0.5, "breadth": {"rising": 1, "flat": 2, "falling": 3, "upperLimit": 4, "lowerLimit": 5}, "tradeValueEok": 9.0, "volatility": null}}},
            "sectors": {"context": ctx, "sectors": {"status": "ok", "value": []}, "flows": {"status": "ok", "value": []}},
            "flow": [
                {"context": ctx, "period": "5", "investors": {"status": "ok", "value": []}, "program": {"status": "ok", "value": []}},
                {"context": ctx, "period": "20", "investors": {"status": "ok", "value": []}, "program": {"status": "ok", "value": []}}
            ],
            "turnover": []
        },
        "kosdaq": {"flow": [], "turnover": []}
    })).unwrap();
    write_snapshot_at(data_path(shared.path(), DataKind::MarketOverview, DAY, "json"), mk_header(DataKind::MarketOverview), overview).unwrap();

    let operator = server::shared_reads::ScreenerStore::open(&shared.path().join("operator.duckdb")).unwrap();
    let screener_copy = shared.path().join("screener-copy.duckdb");
    operator.export_copy(&screener_copy).unwrap();

    let config = ReadsConfig {
        shared_dir: shared.path().to_owned(),
        poll: Duration::from_secs(1),
        financial_db: None,
        screener_db: Some(screener_copy),
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: None,
        archive_dir: None,
        query: Some(QuerySettings { socket, per_second: 1, burst: 2 }),
        latest_reuse: Duration::ZERO,
    };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(shared.path()).await;
    let guard = GuardSettings { client_ip_header: Some(HeaderName::from_static("cf-connecting-ip")), legal_ready: false };
    let harness = Harness::start_with(Options { reads: Some(reads), guard: Some(guard), ..Options::default() }).await;

    let mut stranger = harness.browser();
    for path in [
        "/api/market-overview/index?market=kospi",
        "/api/market-overview/flow?market=kospi",
        "/api/market-overview/sectors?market=kospi",
        "/api/symbols/005930",
        "/api/bars?symbol=IDX:001",
        "/api/quotes?symbols=IDX:001,IDX:101",
    ] {
        let response = stranger.get_signed(path, &[("cf-connecting-ip", "203.0.113.1".to_owned())]).await;
        assert_eq!(response.status(), 200, "{path}");
    }
    let ranking_body = json!({"ranking": serde_json::to_value(ranking).unwrap(), "pages": 1, "trigger": "user"}).to_string();
    let rankings_response = stranger
        .http
        .post(format!("{}/api/rankings", harness.base))
        .header("content-type", "application/json")
        .header("cf-connecting-ip", "203.0.113.1")
        .body(ranking_body)
        .send()
        .await
        .unwrap();
    assert_eq!(rankings_response.status(), 200);

    for path in [
        "/api/bars?symbol=005930",
        "/api/quotes?symbols=005930",
        "/api/quotes?symbols=IDX:001,005930",
        "/api/symbols/005930/order-book",
        "/api/symbols/005930/trades",
        "/api/symbols/005930/day-summary",
        "/api/symbols/005930/quote-totals",
        "/api/symbols/005930/quote-depth",
        "/api/screener/status",
        "/api/heatmap/board",
    ] {
        let response = stranger.get_signed(path, &[("cf-connecting-ip", "203.0.113.2".to_owned())]).await;
        assert_eq!(response.status(), 401, "{path}");
    }
    assert_eq!(stranger.get_signed("/api/rankings", &[("cf-connecting-ip", "203.0.113.2".to_owned())]).await.status(), 405);
    assert_eq!(stranger.post("/api/backtest/run", "{}").await.status(), 401);
    assert_eq!(stranger.post("/api/patterns/similar", SIMILAR_BODY).await.status(), 401);

    assert_eq!(stranger.get_signed("/api/bars?symbol=IDX:001", &[("cf-connecting-ip", "203.0.113.10".to_owned())]).await.status(), 200);
    assert_eq!(stranger.get_signed("/api/bars?symbol=IDX:101", &[("cf-connecting-ip", "203.0.113.10".to_owned())]).await.status(), 200);
    let limited = stranger.get_signed("/api/bars?symbol=IDX:001", &[("cf-connecting-ip", "203.0.113.10".to_owned())]).await;
    assert_eq!(limited.status(), 429);
    assert_eq!(limited.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("no-store"));
    let body: serde_json::Value = limited.json().await.unwrap();
    assert_eq!(body["error"]["reason"], "account_read_limit", "{body}");
    assert_eq!(stranger.get_signed("/api/symbols/005930", &[("cf-connecting-ip", "203.0.113.10".to_owned())]).await.status(), 200);
    assert_eq!(stranger.get_signed("/api/bars?symbol=IDX:001", &[("cf-connecting-ip", "203.0.113.11".to_owned())]).await.status(), 200);
}

#[tokio::test]
async fn public_home_reads_allow_kiwoom_heatmap_board_and_etf_flows_with_per_ip_limits() {
    use api::admission::GuardSettings;
    use api::read_limit::SHARED_READ_BURST;
    use axum::http::HeaderName;
    use serde_json::json;
    use shared_data::{SnapshotBody, SnapshotRow, ThemeEntry, ThemesBody};
    use shared_reads::EtfFolders;

    let shared = tempfile::Builder::new().prefix("api-public-themes-etf").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let received_at = KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap()).unix();
    let mk_header = |kind| Header::new(kind, day, received_at, received_at, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);

    write_snapshot_at(data_path(shared.path(), DataKind::Symbols, DAY, "json"), mk_header(DataKind::Symbols), SymbolsBody { rows: vec![listed("005930", "삼성전자")] }).unwrap();
    let kiwoom_themes = ThemesBody { themes: vec![ThemeEntry { code: "319".into(), name: "조선".into(), members: vec!["005930".into()] }] };
    write_snapshot_at(data_path(shared.path(), DataKind::KiwoomThemes, DAY, "json"), mk_header(DataKind::KiwoomThemes), kiwoom_themes).unwrap();
    let stock_row = SnapshotRow {
        code: "005930".into(),
        day: DAY.into(),
        current_won: 71_000,
        base_won: 70_000,
        open_won: 70_500,
        high_won: 71_500,
        low_won: 70_000,
        volume: 1_000,
        traded_million_won: 500,
        traded_at: Some(received_at),
    };
    let snapshot = SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![stock_row], indices: Vec::new() };
    write_snapshot_at(data_path(shared.path(), DataKind::SnapshotCombined, DAY, "json"), mk_header(DataKind::SnapshotCombined), snapshot.clone()).unwrap();
    write_snapshot_at(data_path(shared.path(), DataKind::SnapshotKrx, DAY, "json"), mk_header(DataKind::SnapshotKrx), snapshot).unwrap();

    let pdf_dir = shared.path().join("etf-pdf");
    let shares_dir = shared.path().join("etf-shares");
    let pdf_day_dir = pdf_dir.join("pdf").join(DAY);
    let shares_days_dir = shares_dir.join("days");
    std::fs::create_dir_all(&pdf_day_dir).unwrap();
    std::fs::create_dir_all(&shares_days_dir).unwrap();
    std::fs::write(
        pdf_day_dir.join("091160.json"),
        r#"{"schemaVersion":1,"code":"091160","asOf":"2026-11-09","holdings":[{"code":"005930","name":"삼성전자","cuQuantity":100.0,"weightBps":6000}]}"#,
    )
    .unwrap();
    std::fs::write(
        shares_days_dir.join("20261106.json"),
        r#"{"schemaVersion":1,"date":"2026-11-06","rows":[{"code":"091160","name":"KODEX 반도체","listedShares":1000000,"aumWon":40000000000,"marketCapWon":40020000000,"nav":40000.0,"closePrice":40020,"tradingValueWon":5000000000}]}"#,
    )
    .unwrap();
    std::fs::write(
        shares_days_dir.join("20261109.json"),
        r#"{"schemaVersion":1,"date":"2026-11-09","rows":[{"code":"091160","name":"KODEX 반도체","listedShares":1200000,"aumWon":48000000000,"marketCapWon":48024000000,"nav":40000.0,"closePrice":40020,"tradingValueWon":6000000000}]}"#,
    )
    .unwrap();

    let operator = server::shared_reads::ScreenerStore::open(&shared.path().join("operator.duckdb")).unwrap();
    let screener_copy = shared.path().join("screener-copy.duckdb");
    operator.export_copy(&screener_copy).unwrap();

    let config = ReadsConfig {
        shared_dir: shared.path().to_owned(),
        poll: Duration::from_secs(1),
        financial_db: None,
        screener_db: Some(screener_copy),
        snapshot_stale_limit: Duration::from_secs(120),
        etf: Some(EtfFolders { pdf_dir, shares_dir }),
        hoga_dir: None,
        archive_dir: None,
        query: None,
        latest_reuse: Duration::ZERO,
    };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(shared.path()).await;
    reads.reload_etf().await;
    let guard = GuardSettings { client_ip_header: Some(HeaderName::from_static("cf-connecting-ip")), legal_ready: false };
    let harness = Harness::start_with(Options { reads: Some(reads), guard: Some(guard), ..Options::default() }).await;

    let mut alice = harness.login("google", "alice").await;
    let personal_themes = json!({"readVersion": 0, "body": {"revision": 1, "themes": [{"id": "t1", "name": "개인테마", "symbols": ["005930"]}]}});
    let saved = alice.send(reqwest::Method::PUT, "/v1/documents/heatmap_themes/main", &personal_themes.to_string()).await;
    assert_eq!(saved.status(), 200);

    let mut stranger = harness.browser();
    for path in [
        "/api/heatmap/board?source=kiwoom",
        "/api/heatmap/board?source=kiwoom&venue=krx&order=rate",
        "/api/heatmap/board?source=kiwoom&venue=combined&order=traded",
    ] {
        let response = stranger.get_signed(path, &[("cf-connecting-ip", "203.0.113.1".to_owned())]).await;
        assert_eq!(response.status(), 200, "{path}");
        let board: serde_json::Value = response.json().await.unwrap();
        assert_eq!(board["source"], "kiwoom", "{path}: {board}");
        let names: Vec<&str> = board["themes"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(names, vec!["조선"], "{path}: {board}");
    }

    for path in [
        "/api/heatmap/board",
        "/api/heatmap/board?venue=krx&order=rate",
        "/api/heatmap/board?source=mine",
        "/api/heatmap/board?source=other",
        "/api/heatmap/board?source=kiwoom&source=mine",
    ] {
        let response = stranger.get_signed(path, &[("cf-connecting-ip", "203.0.113.2".to_owned())]).await;
        assert_eq!(response.status(), 401, "{path}");
    }

    for path in [
        "/api/etf/flows",
        "/api/etf/flows?window=5&direction=inflow&scope=all&sort=amount&limit=20",
    ] {
        let response = stranger.get_signed(path, &[("cf-connecting-ip", "203.0.113.1".to_owned())]).await;
        assert_eq!(response.status(), 200, "{path}");
        let flows: serde_json::Value = response.json().await.unwrap();
        let rows = flows["rows"].as_array().expect("rows array");
        assert!(!rows.is_empty(), "{path}: {flows}");
        assert_eq!(rows[0]["code"], "091160", "{path}: {flows}");
    }

    for path in [
        "/api/etf/funds",
        "/api/etf/funds/091160",
        "/api/etf/funds/091160/shares",
        "/api/etf/funds/091160/history",
        "/api/etf/funds/091160/changes",
        "/api/etf/funds/091160/similar",
        "/api/etf/stocks/005930",
        "/api/etf/accumulation",
    ] {
        let response = stranger.get_signed(path, &[("cf-connecting-ip", "203.0.113.2".to_owned())]).await;
        assert_eq!(response.status(), 401, "{path}");
    }

    let exhaust_ip = [("cf-connecting-ip", "203.0.113.12".to_owned())];
    for step in 0..SHARED_READ_BURST {
        let path = if step % 2 == 0 { "/api/heatmap/board?source=kiwoom" } else { "/api/etf/flows" };
        let response = stranger.get_signed(path, &exhaust_ip).await;
        assert_eq!(response.status(), 200, "step={step} {path}");
    }
    for path in ["/api/heatmap/board?source=kiwoom", "/api/etf/flows"] {
        let limited = stranger.get_signed(path, &exhaust_ip).await;
        assert_eq!(limited.status(), 429, "{path}");
        assert_eq!(limited.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("no-store"), "{path}");
        assert!(limited.headers().get("retry-after").is_some(), "{path}");
        let body: serde_json::Value = limited.json().await.unwrap();
        assert_eq!(body["error"]["reason"], "account_read_limit", "{path}: {body}");
    }

    let other_ip = [("cf-connecting-ip", "203.0.113.13".to_owned())];
    for path in ["/api/heatmap/board?source=kiwoom", "/api/etf/flows"] {
        let response = stranger.get_signed(path, &other_ip).await;
        assert_eq!(response.status(), 200, "{path}");
    }
}

#[tokio::test]
async fn public_home_reads_allow_us_index_futures_with_per_ip_limits() {
    use api::admission::GuardSettings;
    use api::read_limit::SHARED_READ_BURST;
    use axum::http::HeaderName;
    use browser_contract::UnixSeconds;
    use browser_contract::market_overview::{UsIndexFuturesId, UsIndexFuturesQuote};
    use serde_json::json;
    use shared_data::UsIndexFuturesBody;

    let shared = tempfile::Builder::new().prefix("api-public-us-futures").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let as_of = KstTime::from_kst_civil(day, TimeOfDay::hms(9, 50, 0).unwrap()).unix();
    let header = Header::new(DataKind::UsIndexFutures, day, as_of, as_of, Vec::new());
    write_snapshot_at(
        data_path(shared.path(), DataKind::UsIndexFutures, DAY, "json"),
        header,
        UsIndexFuturesBody {
            items: vec![
                UsIndexFuturesQuote { id: UsIndexFuturesId::Nasdaq100, price: 28122.0, change: 3.75, change_rate: 0.01, as_of: UnixSeconds(as_of) },
                UsIndexFuturesQuote { id: UsIndexFuturesId::Sp500, price: 7370.25, change: -1.75, change_rate: -0.02, as_of: UnixSeconds(as_of) },
                UsIndexFuturesQuote { id: UsIndexFuturesId::Dow, price: 49972.0, change: -31.0, change_rate: -0.06, as_of: UnixSeconds(as_of) },
                UsIndexFuturesQuote { id: UsIndexFuturesId::Russell2000, price: 2705.2, change: -2.2, change_rate: -0.08, as_of: UnixSeconds(as_of) },
            ],
        },
    )
    .unwrap();

    let config = ReadsConfig {
        shared_dir: shared.path().to_owned(),
        poll: Duration::from_secs(1),
        financial_db: None,
        screener_db: None,
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: None,
        archive_dir: None,
        query: None,
        latest_reuse: Duration::ZERO,
    };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(shared.path()).await;
    let guard = GuardSettings { client_ip_header: Some(HeaderName::from_static("cf-connecting-ip")), legal_ready: false };
    let harness = Harness::start_with(Options { reads: Some(reads), guard: Some(guard), ..Options::default() }).await;

    let mut stranger = harness.browser();
    let response = stranger
        .get_signed("/api/market-overview/us-index-futures", &[("cf-connecting-ip", "203.0.113.1".to_owned())])
        .await;
    assert_eq!(response.status(), 200);
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(
        body,
        json!({
            "updatedAt": as_of,
            "items": [
                {"id": "nasdaq100", "price": 28122.0, "change": 3.75, "changeRate": 0.01, "asOf": as_of},
                {"id": "sp500", "price": 7370.25, "change": -1.75, "changeRate": -0.02, "asOf": as_of},
                {"id": "dow", "price": 49972.0, "change": -31.0, "changeRate": -0.06, "asOf": as_of},
                {"id": "russell2000", "price": 2705.2, "change": -2.2, "changeRate": -0.08, "asOf": as_of}
            ]
        })
    );

    let global = stranger
        .get_signed("/api/market-overview/global-indices", &[("cf-connecting-ip", "203.0.113.2".to_owned())])
        .await;
    assert_eq!(global.status(), 401);

    let exhaust_ip = [("cf-connecting-ip", "203.0.113.14".to_owned())];
    for step in 0..SHARED_READ_BURST {
        let response = stranger.get_signed("/api/market-overview/us-index-futures", &exhaust_ip).await;
        assert_eq!(response.status(), 200, "step={step}");
    }
    let limited = stranger.get_signed("/api/market-overview/us-index-futures", &exhaust_ip).await;
    assert_eq!(limited.status(), 429);
    assert_eq!(limited.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("no-store"));
    assert!(limited.headers().get("retry-after").is_some());
    let body: serde_json::Value = limited.json().await.unwrap();
    assert_eq!(body["error"]["reason"], "account_read_limit", "{body}");

    let other_ip = [("cf-connecting-ip", "203.0.113.15".to_owned())];
    assert_eq!(stranger.get_signed("/api/market-overview/us-index-futures", &other_ip).await.status(), 200);
}
