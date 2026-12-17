use crate::common;

use std::sync::Arc;
use std::time::Duration;

use api::settings::Settings;
use common::{CATALOG_TOKEN, Harness, Options};
use contract::documents::{DocumentChanges, DocumentConflict, StoredDocument};
use contract::session::SessionView;
use domain::{KstDate, KstTime, TimeOfDay};
use reqwest::Method;
use serde_json::{Value, json};
use shared_data::{Broker, DataKind, Header, ListedRow, SourceKey, SymbolsBody, data_path, write_snapshot_at};
use shared_reads::{Reads, ReadsConfig};

const WORKSPACE: &str = "/internal/v1/heatmap/workspace";
const OWN_DOCUMENT: &str = "/v1/documents/heatmap_themes/main";
const DAY: &str = "20261109";

async fn internal(method: Method, base: &str, path: &str, token: Option<&str>, body: Option<&Value>) -> (u16, Value) {
    let mut request = reqwest::Client::new().request(method, format!("{base}{path}"));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.header("content-type", "application/json").body(body.to_string());
    }
    let response = request.send().await.unwrap();
    let status = response.status().as_u16();
    (status, serde_json::from_str(&response.text().await.unwrap()).unwrap_or(Value::Null))
}

fn themes(names: &[&str], symbols: &[&str], revision: i64) -> Value {
    let themes: Vec<Value> = names.iter().enumerate().map(|(at, name)| json!({"id": format!("t-{at}"), "name": name, "symbols": symbols})).collect();
    json!({"themes": themes, "revision": revision})
}

fn write(read_version: i64, body: Value) -> Value {
    json!({"readVersion": read_version, "body": body})
}

async fn account_of(browser: &mut common::Browser, base: &str) -> contract::ticket::AccountId {
    browser.get(&format!("{base}/v1/session")).await.json::<SessionView>().await.unwrap().account
}

struct Workspace {
    harness: Harness,
    base: String,
    owner: common::Browser,
    other: common::Browser,
}

async fn workspace() -> Workspace {
    let harness = Harness::start_with(Options { catalog_token: Some(CATALOG_TOKEN.to_owned()), ..Options::default() }).await;
    let mut owner = harness.login("google", "owner").await;
    let other = harness.login("naver", "other").await;
    let account = account_of(&mut owner, &harness.base).await;
    let base = harness
        .second_instance_with(|config| {
            config.operator.accounts.insert(account);
            config.operator.catalog_workspace = Some(account);
        })
        .await;
    Workspace { owner: owner.on(base.clone()), other: other.on(base.clone()), base, harness }
}

#[tokio::test]
async fn the_workspace_is_hidden_without_a_token_or_a_workspace_account() {
    let space = workspace().await;
    let body = write(0, themes(&["A"], &[], 1));
    for method in [Method::GET, Method::PUT] {
        let sent = (method == Method::PUT).then_some(&body);
        assert_eq!(internal(method.clone(), &space.base, WORKSPACE, None, sent).await.0, 401);
        assert_eq!(internal(method.clone(), &space.base, WORKSPACE, Some("wrong-token-wrong-token-wrong-token"), sent).await.0, 401);
        assert_eq!(internal(method, &space.harness.base, WORKSPACE, Some(CATALOG_TOKEN), sent).await.0, 404, "작업 공간 미설정");
    }
    let without_token = space.harness.second_instance_with(|config| config.catalog_token = None).await;
    assert_eq!(internal(Method::GET, &without_token, WORKSPACE, Some(CATALOG_TOKEN), None).await.0, 404);
    let (status, body) = internal(Method::GET, &space.base, WORKSPACE, Some(CATALOG_TOKEN), None).await;
    assert_eq!((status, body["code"].as_str()), (404, Some("document_not_found")));
}

#[tokio::test]
async fn a_write_is_the_owners_document_with_the_same_checks_versions_and_change_feed() {
    let mut space = workspace().await;
    let other_themes = themes(&["남의 것"], &["005930"], 1);
    assert_eq!(space.other.send(Method::PUT, OWN_DOCUMENT, &write(0, other_themes.clone()).to_string()).await.status(), 200);

    let first = themes(&["반도체"], &["005930", "000660"], 10);
    let (status, written) = internal(Method::PUT, &space.base, WORKSPACE, Some(CATALOG_TOKEN), Some(&write(0, first.clone()))).await;
    assert_eq!((status, written["version"].as_i64(), &written["body"]), (200, Some(1), &first));
    let (status, read) = internal(Method::GET, &space.base, WORKSPACE, Some(CATALOG_TOKEN), None).await;
    assert_eq!((status, &read), (200, &written));

    let own: StoredDocument = space.owner.get(&format!("{}{OWN_DOCUMENT}", space.base)).await.json().await.unwrap();
    assert_eq!(own.body, Some(first));
    let changes: DocumentChanges = space.owner.get(&format!("{}/v1/document-changes", space.base)).await.json().await.unwrap();
    assert_eq!(changes.changes.iter().map(|change| change.id.as_str()).collect::<Vec<_>>(), ["main"]);
    let untouched: StoredDocument = space.other.get(&format!("{}{OWN_DOCUMENT}", space.base)).await.json().await.unwrap();
    assert_eq!((untouched.version, untouched.body), (1, Some(other_themes)));

    let (status, conflict) = internal(Method::PUT, &space.base, WORKSPACE, Some(CATALOG_TOKEN), Some(&write(0, themes(&["늦은 편집"], &[], 11)))).await;
    let conflict: DocumentConflict = serde_json::from_value(conflict).unwrap();
    assert_eq!((status, conflict.code.as_str(), conflict.latest.map(|latest| latest.version)), (409, "version_conflict", Some(1)));

    let too_many: Vec<String> = (0..101).map(|at| format!("테마{at}")).collect();
    let too_many: Vec<&str> = too_many.iter().map(String::as_str).collect();
    let too_wide: Vec<String> = (0..61).map(|at| format!("{at:06}")).collect();
    let too_wide: Vec<&str> = too_wide.iter().map(String::as_str).collect();
    for refused in [themes(&too_many, &[], 12), themes(&["넓음"], &too_wide, 12), json!({"themes": "아님"})] {
        let (status, body) = internal(Method::PUT, &space.base, WORKSPACE, Some(CATALOG_TOKEN), Some(&write(1, refused))).await;
        assert_eq!((status, body["code"].as_str()), (400, Some("invalid_request")), "{body}");
    }
    assert_eq!(internal(Method::GET, &space.base, WORKSPACE, Some(CATALOG_TOKEN), None).await.1["version"], 1);
}

fn listed(code: &str, name: &str) -> ListedRow {
    ListedRow { code: code.into(), name: name.into(), market_code: "0".into(), company_class_name: String::new(), nxt_enable: "Y".into(), reg_day: "19750611".into(), audit_info: "정상".into(), state: String::new(), list_count: "1000".into() }
}

async fn symbol_reads(dir: &std::path::Path) -> Arc<Reads> {
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let header = Header::new(DataKind::Symbols, day, 1, 1, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot_at(data_path(dir, DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![listed("005930", "삼성전자"), listed("009150", "삼성전기")] }).unwrap();
    let config = ReadsConfig { shared_dir: dir.to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::frozen(KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap()))).unwrap();
    reads.refresh(dir).await;
    reads
}

#[tokio::test]
async fn the_internal_symbol_paths_answer_as_the_shared_reads_do_with_flat_errors() {
    let dir = tempfile::Builder::new().prefix("api-workspace").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let harness = Harness::start_with(Options { reads: Some(symbol_reads(dir.path()).await), catalog_token: Some(CATALOG_TOKEN.to_owned()), ..Options::default() }).await;
    let mut member = harness.login("google", "member").await;
    for query in ["?q=%EC%82%BC%EC%84%B1", "?q=", "?q=005930&market=nowhere", "/005930", "/999999", "/bad"] {
        let shared = member.get(&format!("{}/api/symbols{query}", harness.base)).await;
        let status = shared.status().as_u16();
        let body = shared.json::<Value>().await.unwrap();
        let flat = body.get("error").map(|error| serde_json::json!({ "code": error["code"], "message": error["message"] }));
        let expected = (status, flat.unwrap_or(body));
        let found = internal(Method::GET, &harness.base, &format!("/internal/v1/symbols{query}"), Some(CATALOG_TOKEN), None).await;
        assert_eq!(found, expected, "{query}");
    }
    assert_eq!(internal(Method::GET, &harness.base, "/internal/v1/symbols/005930", Some(CATALOG_TOKEN), None).await.1["name"], "삼성전자");
    for path in ["/internal/v1/symbols?q=a", "/internal/v1/symbols/005930"] {
        assert_eq!(internal(Method::GET, &harness.base, path, None, None).await.0, 401, "{path}");
    }
}

#[test]
fn a_workspace_account_outside_the_operator_and_editor_lists_refuses_to_start() {
    let account = "AAAAAAAAAAAAAAAAAAAAAA";
    let stranger = "AQEBAQEBAQEBAQEBAQEBAQ";
    let settings = |extra: &[(&str, &str)]| {
        let base = [
            ("TIKK_API_PUBLIC_ORIGIN", "https://app.example"),
            ("TIKK_API_DB_PATH", "/var/lib/tikk-api/api.db"),
            ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
            ("TIKK_API_GOOGLE_CLIENT_ID", "id"),
            ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
        ];
        Settings::from_values(&base.iter().chain(extra).map(|(name, value)| (name.to_string(), value.to_string())).collect())
    };
    for list in ["TIKK_API_OPERATORS", "TIKK_API_CATALOG_EDITORS"] {
        let allowed = settings(&[(list, account), ("TIKK_API_CATALOG_WORKSPACE", account)]).unwrap_or_else(|error| panic!("{list}: {error:?}"));
        assert!(allowed.config.operator.catalog_workspace.is_some());
    }
    assert!(settings(&[]).unwrap().config.operator.catalog_workspace.is_none());
    for value in [stranger, "not-an-account", "AAAAAAAAAAAAAAAAAAAAAA,AAAAAAAAAAAAAAAAAAAAAA"] {
        assert!(settings(&[("TIKK_API_OPERATORS", account), ("TIKK_API_CATALOG_WORKSPACE", value)]).is_err(), "{value}");
    }
}
