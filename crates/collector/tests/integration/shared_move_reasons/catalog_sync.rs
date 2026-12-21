use std::os::unix::fs::MetadataExt;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::header::{AUTHORIZATION, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use collector::shared::move_reasons::{
    CATALOG_PATH, CATALOG_TOKEN_ENV, CatalogSyncer, RECOMMENDED_THEMES_ETAG_FILE,
    RECOMMENDED_THEMES_FILE, SyncError, SyncOutcome, ThemeSource, load_recommended_themes,
};
use contract::heatmap_catalog::MAX_CATALOG_BODY_BYTES;
use serde_json::json;
use tokio::process::Command;

const TEST_TOKEN: &str = "fake-catalog-token-for-test";

#[derive(Clone)]
enum ServerMode {
    Catalog {
        etag: String,
        body: String,
    },
    Raw {
        status: StatusCode,
        etag: Option<String>,
        body: Vec<u8>,
    },
}

struct RecordedRequest {
    auth: Option<String>,
    if_none_match: Option<String>,
}

struct FakeCatalogServer {
    mode: Mutex<ServerMode>,
    requests: Mutex<Vec<RecordedRequest>>,
    hits: AtomicUsize,
}

impl FakeCatalogServer {
    fn new(etag: &str, body: String) -> Arc<Self> {
        Arc::new(Self {
            mode: Mutex::new(ServerMode::Catalog { etag: etag.to_owned(), body }),
            requests: Mutex::new(Vec::new()),
            hits: AtomicUsize::new(0),
        })
    }

    fn set_catalog(&self, etag: &str, body: String) {
        *self.mode.lock().unwrap() = ServerMode::Catalog { etag: etag.to_owned(), body };
    }

    fn set_raw(&self, status: StatusCode, etag: Option<&str>, body: Vec<u8>) {
        *self.mode.lock().unwrap() = ServerMode::Raw {
            status,
            etag: etag.map(str::to_owned),
            body,
        };
    }
}

async fn handle_catalog(State(server): State<Arc<FakeCatalogServer>>, headers: HeaderMap) -> Response {
    server.hits.fetch_add(1, Ordering::SeqCst);
    let auth = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let if_none_match = headers
        .get(IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    server.requests.lock().unwrap().push(RecordedRequest {
        auth: auth.clone(),
        if_none_match: if_none_match.clone(),
    });

    if auth.as_deref() != Some(&format!("Bearer {TEST_TOKEN}")) {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    let mode = server.mode.lock().unwrap().clone();
    match mode {
        ServerMode::Catalog { etag, body } => {
            let header = HeaderValue::from_str(&etag).unwrap();
            if if_none_match.as_deref() == Some(etag.as_str()) {
                return (StatusCode::NOT_MODIFIED, [(ETAG, header)]).into_response();
            }
            (StatusCode::OK, [(ETAG, header)], body).into_response()
        }
        ServerMode::Raw { status, etag, body } => {
            let mut builder = Response::builder().status(status);
            if let Some(tag) = etag {
                builder = builder.header(ETAG, tag);
            }
            builder.body(Body::from(body)).unwrap()
        }
    }
}

async fn spawn_server(state: Arc<FakeCatalogServer>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route(CATALOG_PATH, get(handle_catalog))
        .with_state(state);
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    base
}

fn catalog_json(version: i64, themes: serde_json::Value) -> String {
    json!({
        "version": version,
        "updatedAtMs": 1_795_000_000_000i64 + version * 1_000,
        "themes": themes,
    })
    .to_string()
}

#[tokio::test]
async fn initial_sync_writes_atomically_and_load_recommended_themes_reads_back() {
    let body = catalog_json(
        1,
        json!([
            {"id": "t1", "name": "조선", "symbols": ["009540", "010140"]},
            {"id": "t2", "name": "원전", "symbols": ["034020"]}
        ]),
    );
    let server = FakeCatalogServer::new("\"c1\"", body);
    let base_url = spawn_server(server.clone()).await;
    let dir = tempfile::tempdir().unwrap();

    let syncer = CatalogSyncer::new(&base_url, TEST_TOKEN).unwrap();
    let outcome = syncer.sync_once(dir.path()).await.unwrap();
    assert_eq!(
        outcome,
        SyncOutcome::Updated { version: 1, theme_count: 2, etag: Some("\"c1\"".to_owned()) }
    );

    let requests = server.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].auth.as_deref(), Some("Bearer fake-catalog-token-for-test"));
    assert_eq!(requests[0].if_none_match, None);

    let mut entries: Vec<String> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    entries.sort();
    assert_eq!(entries, vec![RECOMMENDED_THEMES_ETAG_FILE, RECOMMENDED_THEMES_FILE]);
    assert_eq!(
        std::fs::read_to_string(dir.path().join(RECOMMENDED_THEMES_ETAG_FILE)).unwrap(),
        "\"c1\""
    );

    let loaded = load_recommended_themes(dir.path(), None);
    assert_eq!(loaded.len(), 2);
    assert_eq!(loaded[0].source, ThemeSource::Recommended);
    assert_eq!(loaded[0].name, "조선");
    assert_eq!(loaded[0].members, vec!["009540", "010140"]);
    assert_eq!(loaded[1].source, ThemeSource::Recommended);
    assert_eq!(loaded[1].name, "원전");
    assert_eq!(loaded[1].members, vec!["034020"]);
}

#[tokio::test]
async fn matching_etag_returns_not_modified_without_rewriting_file() {
    let body = catalog_json(2, json!([{"id": "t1", "name": "반도체", "symbols": ["005930", "000660"]}]));
    let server = FakeCatalogServer::new("\"c2\"", body);
    let base_url = spawn_server(server.clone()).await;
    let dir = tempfile::tempdir().unwrap();

    let syncer = CatalogSyncer::new(&base_url, TEST_TOKEN).unwrap();
    syncer.sync_once(dir.path()).await.unwrap();

    let target = dir.path().join(RECOMMENDED_THEMES_FILE);
    let before_meta = std::fs::metadata(&target).unwrap();
    let before_ino = before_meta.ino();
    let before_mtime = (before_meta.mtime(), before_meta.mtime_nsec());

    let outcome = syncer.sync_once(dir.path()).await.unwrap();
    assert_eq!(outcome, SyncOutcome::NotModified { etag: "\"c2\"".to_owned() });

    let after_meta = std::fs::metadata(&target).unwrap();
    assert_eq!(after_meta.ino(), before_ino);
    assert_eq!((after_meta.mtime(), after_meta.mtime_nsec()), before_mtime);

    let requests = server.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1].if_none_match.as_deref(), Some("\"c2\""));
}

#[tokio::test]
async fn updated_catalog_version_replaces_file_atomically_and_updates_etag() {
    let body_v1 = catalog_json(1, json!([{"id": "t1", "name": "조선", "symbols": ["009540"]}]));
    let server = FakeCatalogServer::new("\"c1\"", body_v1);
    let base_url = spawn_server(server.clone()).await;
    let dir = tempfile::tempdir().unwrap();

    let syncer = CatalogSyncer::new(&base_url, TEST_TOKEN).unwrap();
    syncer.sync_once(dir.path()).await.unwrap();

    let target = dir.path().join(RECOMMENDED_THEMES_FILE);
    let first_bytes = std::fs::read(&target).unwrap();
    let first_ino = std::fs::metadata(&target).unwrap().ino();

    let body_v2 = catalog_json(
        2,
        json!([
            {"id": "t1", "name": "조선", "symbols": ["009540", "329180"]},
            {"id": "t3", "name": "방산", "symbols": ["012450"]}
        ]),
    );
    server.set_catalog("\"c2\"", body_v2.clone());

    let outcome = syncer.sync_once(dir.path()).await.unwrap();
    assert_eq!(
        outcome,
        SyncOutcome::Updated { version: 2, theme_count: 2, etag: Some("\"c2\"".to_owned()) }
    );

    let second_bytes = std::fs::read(&target).unwrap();
    let second_ino = std::fs::metadata(&target).unwrap().ino();
    assert_ne!(second_bytes, first_bytes);
    assert_eq!(second_bytes, body_v2.as_bytes());
    assert_ne!(second_ino, first_ino);
    assert_eq!(
        std::fs::read_to_string(dir.path().join(RECOMMENDED_THEMES_ETAG_FILE)).unwrap(),
        "\"c2\""
    );

    let loaded = load_recommended_themes(dir.path(), None);
    assert_eq!(loaded.len(), 2);
    assert_eq!(loaded[0].name, "조선");
    assert_eq!(loaded[0].members, vec!["009540", "329180"]);
    assert_eq!(loaded[1].name, "방산");
    assert_eq!(loaded[1].members, vec!["012450"]);
}

#[tokio::test]
async fn server_errors_invalid_json_and_oversized_body_preserve_existing_files() {
    let initial_body = catalog_json(5, json!([{"id": "t1", "name": "원전", "symbols": ["034020"]}]));
    let server = FakeCatalogServer::new("\"c5\"", initial_body.clone());
    let base_url = spawn_server(server.clone()).await;
    let dir = tempfile::tempdir().unwrap();

    let syncer = CatalogSyncer::new(&base_url, TEST_TOKEN).unwrap();
    syncer.sync_once(dir.path()).await.unwrap();

    let target = dir.path().join(RECOMMENDED_THEMES_FILE);
    let etag_file = dir.path().join(RECOMMENDED_THEMES_ETAG_FILE);
    let orig_ino = std::fs::metadata(&target).unwrap().ino();

    server.set_raw(StatusCode::INTERNAL_SERVER_ERROR, None, b"boom".to_vec());
    let err_500 = syncer.sync_once(dir.path()).await.unwrap_err();
    assert!(matches!(err_500, SyncError::HttpStatus(500)));

    let wrong_token_syncer = CatalogSyncer::new(&base_url, "wrong-token").unwrap();
    let err_401 = wrong_token_syncer.sync_once(dir.path()).await.unwrap_err();
    assert!(matches!(err_401, SyncError::HttpStatus(401)));

    server.set_raw(StatusCode::OK, Some("\"c6\""), b"{not valid json".to_vec());
    let err_json = syncer.sync_once(dir.path()).await.unwrap_err();
    assert!(matches!(err_json, SyncError::InvalidCatalog(_)));

    let oversized = vec![b' '; MAX_CATALOG_BODY_BYTES + 1];
    server.set_raw(StatusCode::OK, Some("\"c7\""), oversized);
    let err_large = syncer.sync_once(dir.path()).await.unwrap_err();
    assert!(matches!(err_large, SyncError::ResponseTooLarge { limit } if limit == MAX_CATALOG_BODY_BYTES));

    assert_eq!(std::fs::read_to_string(&target).unwrap(), initial_body);
    assert_eq!(std::fs::metadata(&target).unwrap().ino(), orig_ino);
    assert_eq!(std::fs::read_to_string(&etag_file).unwrap(), "\"c5\"");
}

#[tokio::test]
async fn missing_target_with_stale_etag_omits_if_none_match_and_restores_file() {
    let body = catalog_json(3, json!([{"id": "t1", "name": "바이오", "symbols": ["207940"]}]));
    let server = FakeCatalogServer::new("\"c3\"", body);
    let base_url = spawn_server(server.clone()).await;
    let dir = tempfile::tempdir().unwrap();

    let syncer = CatalogSyncer::new(&base_url, TEST_TOKEN).unwrap();
    syncer.sync_once(dir.path()).await.unwrap();

    let target = dir.path().join(RECOMMENDED_THEMES_FILE);
    std::fs::remove_file(&target).unwrap();
    assert!(dir.path().join(RECOMMENDED_THEMES_ETAG_FILE).is_file());

    let outcome = syncer.sync_once(dir.path()).await.unwrap();
    assert_eq!(
        outcome,
        SyncOutcome::Updated { version: 3, theme_count: 1, etag: Some("\"c3\"".to_owned()) }
    );
    assert!(target.is_file());

    let requests = server.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1].if_none_match, None);

    let loaded = load_recommended_themes(dir.path(), None);
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].name, "바이오");
    assert_eq!(loaded[0].members, vec!["207940"]);
}

#[tokio::test]
async fn cli_binary_syncs_with_env_token_and_exits_2_without_token_before_http() {
    let body = catalog_json(4, json!([{"id": "t1", "name": "로봇", "symbols": ["277810"]}]));
    let server = FakeCatalogServer::new("\"c4\"", body);
    let base_url = spawn_server(server.clone()).await;
    let dir = tempfile::tempdir().unwrap();
    let shared_arg = dir.path().display().to_string();

    for token_env in [None, Some(""), Some("   ")] {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_collector"));
        cmd.args(["sync-recommended-themes", "--shared", &shared_arg, "--url", &base_url]);
        match token_env {
            Some(val) => {
                cmd.env(CATALOG_TOKEN_ENV, val);
            }
            None => {
                cmd.env_remove(CATALOG_TOKEN_ENV);
            }
        }
        let output = cmd.output().await.unwrap();
        assert_eq!(output.status.code(), Some(2));
    }
    assert_eq!(server.hits.load(Ordering::SeqCst), 0);

    let output = Command::new(env!("CARGO_BIN_EXE_collector"))
        .args(["sync-recommended-themes", "--shared", &shared_arg, "--url", &base_url])
        .env(CATALOG_TOKEN_ENV, TEST_TOKEN)
        .output()
        .await
        .unwrap();
    assert!(
        output.status.success(),
        "stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(server.hits.load(Ordering::SeqCst), 1);

    let loaded = load_recommended_themes(dir.path(), None);
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].source, ThemeSource::Recommended);
    assert_eq!(loaded[0].name, "로봇");
    assert_eq!(loaded[0].members, vec!["277810"]);
}

#[tokio::test]
async fn etag_edge_cases_handle_missing_etag_rotated_304_and_unsolicited_304() {
    let body_v1 = catalog_json(1, json!([{"id": "t1", "name": "조선", "symbols": ["009540"]}]));
    let server = FakeCatalogServer::new("\"c1\"", body_v1.clone());
    let base_url = spawn_server(server.clone()).await;
    let dir = tempfile::tempdir().unwrap();
    let syncer = CatalogSyncer::new(&base_url, TEST_TOKEN).unwrap();

    server.set_raw(StatusCode::NOT_MODIFIED, Some("\"c1\""), Vec::new());
    let unsolicited = syncer.sync_once(dir.path()).await.unwrap_err();
    assert!(matches!(unsolicited, SyncError::HttpStatus(304)));
    assert!(!dir.path().join(RECOMMENDED_THEMES_FILE).exists());

    server.set_catalog("\"c1\"", body_v1);
    syncer.sync_once(dir.path()).await.unwrap();
    let target = dir.path().join(RECOMMENDED_THEMES_FILE);
    let etag_file = dir.path().join(RECOMMENDED_THEMES_ETAG_FILE);
    let before_ino = std::fs::metadata(&target).unwrap().ino();

    server.set_raw(StatusCode::NOT_MODIFIED, Some("W/\"c1\""), Vec::new());
    let rotated = syncer.sync_once(dir.path()).await.unwrap();
    assert_eq!(rotated, SyncOutcome::NotModified { etag: "W/\"c1\"".to_owned() });
    assert_eq!(std::fs::metadata(&target).unwrap().ino(), before_ino);
    assert_eq!(std::fs::read_to_string(&etag_file).unwrap(), "W/\"c1\"");

    let body_v2 = catalog_json(2, json!([{"id": "t2", "name": "방산", "symbols": ["012450"]}]));
    server.set_raw(StatusCode::OK, None, body_v2.into_bytes());
    let no_etag = syncer.sync_once(dir.path()).await.unwrap();
    assert_eq!(no_etag, SyncOutcome::Updated { version: 2, theme_count: 1, etag: None });
    assert!(!etag_file.exists());
    let loaded = load_recommended_themes(dir.path(), None);
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].name, "방산");
}
