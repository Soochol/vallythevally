mod common;

use std::time::Duration;

use common::{Harness, Options};
use domain::{KstDate, KstTime, TimeOfDay};
use server::shared_data::{Broker, DataKind, Header, ListedRow, SourceKey, SymbolsBody, data_path, write_snapshot_at};
use shared_reads::{Reads, ReadsConfig};

const DAY: &str = "20261109";

fn listed(code: &str, name: &str) -> ListedRow {
    ListedRow { code: code.into(), name: name.into(), market_code: "0".into(), company_class_name: String::new(), nxt_enable: "Y".into(), reg_day: "19750611".into(), audit_info: "정상".into(), list_count: "1000".into() }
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
    let reads = Reads::new(&config, server::clock::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(dir.path()).await;
    let harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;

    let mut stranger = harness.browser();
    let refused = stranger.get(&format!("{}/api/symbols/005930", harness.base)).await;
    assert_eq!(refused.status(), 401);

    let mut alice = harness.login("google", "alice").await;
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
    let reads = Reads::new(&config, server::clock::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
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
}

#[tokio::test]
async fn operator_key_reads_are_limited_per_account_and_say_when_to_ask_again() {
    use api::clock::Clock;
    use api::read_limit::{OPERATOR_READ_BURST, OPERATOR_READS_PER_SEC};
    let dir = tempfile::Builder::new().prefix("api-read-limit").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let header = Header::new(DataKind::Symbols, KstDate::parse_yyyymmdd(DAY).unwrap(), 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![listed("005930", "삼성전자")] }).unwrap();
    let config = ReadsConfig { shared_dir: dir.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, server::clock::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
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
    assert_eq!((body["error"]["code"].as_str(), body["error"]["reason"].as_str()), (Some("kiwoom_unavailable"), Some("rate_limited")));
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
    let reads = Reads::new(&config, server::clock::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(dir.path()).await;
    let harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;

    let mut stranger = harness.browser();
    let mode = stranger.get(&format!("{}/api/server-mode", harness.base)).await;
    assert_eq!(mode.status(), 200);
    assert_eq!(mode.headers().get("cache-control").and_then(|value| value.to_str().ok()), Some("no-store"));
    let body: serde_json::Value = mode.json().await.unwrap();
    assert_eq!(body, serde_json::json!({ "mode": "public" }));
    assert_eq!(stranger.get(&format!("{}/api/screener/status", harness.base)).await.status(), 401);
    assert_eq!(stranger.get(&format!("{}/api/symbols/005930", harness.base)).await.status(), 401);

    let mut alice = harness.login("google", "alice").await;
    let signed_in_mode = alice.get(&format!("{}/api/server-mode", harness.base)).await;
    assert_eq!(signed_in_mode.status(), 200);
    assert_eq!(signed_in_mode.json::<serde_json::Value>().await.unwrap(), serde_json::json!({ "mode": "public" }));
    assert_eq!(alice.get(&format!("{}/api/screener/status", harness.base)).await.status(), 200);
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
    let reads = Reads::new(&config, server::clock::Clock::frozen(KstTime::from_kst_civil(KstDate::parse_yyyymmdd(DAY).unwrap(), TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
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
