use crate::common;

use std::path::Path;
use std::time::Duration;

use api::clock::Clock;
use api::read_limit::{ACCOUNT_RETRY_SPREAD_SECS, OPERATOR_READ_BURST, ReadClass};
use axum::Router;
use common::{Browser, Harness, Options};
use domain::{KstDate, KstTime, TimeOfDay};
use shared_data::{Broker, DataKind, Header, ListedRow, SourceKey, SymbolsBody, data_path, write_snapshot_at};
use shared_reads::{QuerySettings, Reads, ReadsConfig};

const DAY: &str = "20261109";
const WORKSPACE_OPEN: &str = include_str!("../fixtures/workspace_open.txt");

struct Front {
    harness: Harness,
    _shared: tempfile::TempDir,
    _sockets: tempfile::TempDir,
}

fn serve_fake_query_pool(socket: &Path) {
    let listener = tokio::net::UnixListener::bind(socket).unwrap();
    let app = Router::new().fallback(|| async { axum::Json(serde_json::json!({})) });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
}

async fn front(per_second: u32, burst: u32) -> Front {
    let shared = tempfile::Builder::new().prefix("api-limit").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let sockets = tempfile::Builder::new().prefix("lim").tempdir_in("/tmp").unwrap();
    let socket = sockets.path().join("q.sock");
    serve_fake_query_pool(&socket);
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let header = Header::new(DataKind::Symbols, day, 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    let row = ListedRow { code: "005930".into(), name: "삼성전자".into(), market_code: "0".into(), company_class_name: String::new(), nxt_enable: "Y".into(), reg_day: "19750611".into(), audit_info: "정상".into(), state: String::new(), list_count: "1000".into() };
    write_snapshot_at(data_path(shared.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![row] }).unwrap();
    let query = QuerySettings { socket, per_second, burst };
    let config = ReadsConfig { shared_dir: shared.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: Some(query), latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(shared.path()).await;
    let harness = Harness::start_with(Options { reads: Some(reads), ..Options::default() }).await;
    Front { harness, _shared: shared, _sockets: sockets }
}

async fn open_workspace(browser: &mut Browser, base: &str) -> Vec<String> {
    let mut refused = Vec::new();
    for line in WORKSPACE_OPEN.lines() {
        let (method, path) = line.split_once(' ').unwrap();
        let status = match method {
            "GET" => browser.get(&format!("{base}{path}")).await.status(),
            _ => browser.send(reqwest::Method::POST, path, "{}").await.status(),
        };
        if status == 429 {
            refused.push(line.to_owned());
        }
    }
    refused
}

async fn refusal(browser: &mut Browser, url: &str) -> (String, i64) {
    let response = browser.get(url).await;
    assert_eq!(response.status(), 429);
    let retry_after: i64 = response.headers()["retry-after"].to_str().unwrap().parse().unwrap();
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(body["error"]["code"], "kiwoom_unavailable", "{body}");
    let reason = body["error"]["reason"].as_str().unwrap().to_owned();
    let retry_at = body["error"]["retryAt"].as_i64().unwrap();
    (reason, retry_at - retry_after)
}

#[tokio::test]
async fn two_tabs_opening_and_reloading_a_seventeen_window_workspace_are_never_refused() {
    let front = front(api::settings::DEFAULT_QUERY_PER_SECOND, api::settings::DEFAULT_QUERY_BURST).await;
    let base = front.harness.base.clone();
    let mut alice = front.harness.login("google", "alice").await;
    let source_reads = WORKSPACE_OPEN.lines().filter_map(|line| line.split_once(' ')).filter(|(_, path)| ReadClass::of(path.split('?').next().unwrap()) == ReadClass::Operator).count();
    assert_eq!(source_reads, 27);
    for tab_load in 1..=4 {
        assert_eq!(open_workspace(&mut alice, &base).await, Vec::<String>::new(), "{tab_load}번째 열기");
    }
}

#[tokio::test]
async fn an_account_over_its_limit_gets_its_own_reason_and_retry_times_spread_apart() {
    let front = front(1, 3).await;
    let mut alice = front.harness.login("google", "alice").await;
    let bars = format!("{}/api/bars?symbol=005930&period=D", front.harness.base);
    for _ in 0..3 {
        assert_eq!(alice.get(&bars).await.status(), 200);
    }
    let now = front.harness.clock.now_secs();
    let mut waits = Vec::new();
    for _ in 0..=ACCOUNT_RETRY_SPREAD_SECS {
        let response = alice.get(&bars).await;
        assert_eq!(response.status(), 429);
        let retry_after: i64 = response.headers()["retry-after"].to_str().unwrap().parse().unwrap();
        let body: serde_json::Value = response.json().await.unwrap();
        assert_eq!(body["error"]["reason"], "account_read_limit", "{body}");
        assert_eq!(body["error"]["retryAt"].as_i64(), Some(now + retry_after), "{body}");
        waits.push(retry_after);
    }
    assert_eq!(waits, [1, 2, 3]);
    let (reason, answered_at) = refusal(&mut alice, &bars).await;
    assert_eq!((reason.as_str(), answered_at), ("account_read_limit", now));

    let mut bob = front.harness.login("naver", "bob").await;
    assert_eq!(bob.get(&bars).await.status(), 200, "다른 계정의 몫은 그대로다");
}

#[tokio::test]
async fn reads_answered_from_collected_files_do_not_use_up_the_source_budget() {
    let front = front(1, 2).await;
    let mut alice = front.harness.login("google", "alice").await;
    let intraday = format!("{}/api/symbols/005930/program-series?period=1m", front.harness.base);
    for _ in 0..OPERATOR_READ_BURST + 5 {
        assert_eq!(alice.get(&intraday).await.status(), 200);
    }
    let bars = format!("{}/api/bars?symbol=005930&period=D", front.harness.base);
    assert_eq!(alice.get(&bars).await.status(), 200);
    assert_eq!(alice.get(&bars).await.status(), 200);
    assert_eq!(alice.get(&bars).await.status(), 429);
}
