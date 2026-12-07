mod common;

use api::store::CatalogPublishVia;
use common::{CATALOG_TOKEN, Device, Harness, INTERNAL_TOKEN, Options};
use contract::audit::{AuditEvent, AuditHash, AuditPage, verify_chain};
use contract::documents::DocumentChanges;
use contract::heatmap_catalog::{CatalogConflict, CatalogTheme, HeatmapCatalog, HeatmapCatalogPublish, MAX_CATALOG_BODY_BYTES};
use contract::session::{ApiErrorBody, SessionView};
use contract::SymbolCode;
use reqwest::Method;
use serde_json::json;

fn theme(id: &str, name: &str, symbols: &[&str]) -> CatalogTheme {
    CatalogTheme { id: id.to_owned(), name: name.to_owned(), symbols: symbols.iter().map(|code| SymbolCode::parse(code).unwrap()).collect() }
}

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    (status, response.json::<ApiErrorBody>().await.unwrap().code)
}

async fn publish_body(base_version: i64, themes: Vec<CatalogTheme>, note: Option<&str>) -> String {
    serde_json::to_string(&HeatmapCatalogPublish { base_version, themes, note: note.map(str::to_owned) }).unwrap()
}

#[tokio::test]
async fn catalog_read_requires_session_starts_at_version_zero_and_supports_etag_304() {
    let harness = Harness::start().await;
    let unauthenticated = harness.browser().get(&format!("{}/v1/heatmap/catalog", harness.base)).await;
    assert_eq!(error_code(unauthenticated).await, (401, "unauthorized".to_owned()));

    let mut reader = harness.login("google", "reader").await;
    let first = reader.get(&format!("{}/v1/heatmap/catalog", harness.base)).await;
    assert_eq!(first.status(), 200);
    assert_eq!(first.headers().get("etag").and_then(|v| v.to_str().ok()), Some("\"c0\""));
    assert_eq!(first.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("no-store"));
    let body: HeatmapCatalog = first.json().await.unwrap();
    assert_eq!(body, HeatmapCatalog::empty());

    let not_modified = reader.get_signed("/v1/heatmap/catalog", &[("if-none-match", "\"c0\"".to_owned())]).await;
    assert_eq!(not_modified.status(), 304);
    assert_eq!(not_modified.headers().get("etag").and_then(|v| v.to_str().ok()), Some("\"c0\""));
    assert!(not_modified.bytes().await.unwrap().is_empty());

    let weak_not_modified = reader.get_signed("/v1/heatmap/catalog", &[("if-none-match", "W/\"c0\"".to_owned())]).await;
    assert_eq!(weak_not_modified.status(), 304);

    let miss = reader.get_signed("/v1/heatmap/catalog", &[("if-none-match", "\"c1\"".to_owned())]).await;
    assert_eq!(miss.status(), 200);
}

#[tokio::test]
async fn session_publish_enforces_editor_permission_conflicts_validation_audit_and_isolation() {
    let harness = Harness::start().await;
    let mut editor = harness.login("google", "editor").await;
    let mut reader = harness.login("naver", "reader").await;
    let editor_view: SessionView = editor.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();
    let editor_account = editor_view.account;

    let personal_body = json!({"readVersion": 0, "body": {"themes": [{"id": "mine-1", "name": "내 테마", "symbols": ["005930"]}], "revision": 1}});
    assert_eq!(reader.send(Method::PUT, "/v1/documents/heatmap_themes/main", &personal_body.to_string()).await.status(), 200);
    let reader_changes_before: DocumentChanges = reader.get(&format!("{}/v1/document-changes", harness.base)).await.json().await.unwrap();

    let editor_base = harness
        .second_instance_with(|config| {
            config.catalog_editors.insert(editor_account);
        })
        .await;
    let mut editor = editor.on(editor_base.clone());
    let mut reader = reader.on(editor_base.clone());

    let device = Device::new();
    assert_eq!(editor.post("/v1/device-key", &device.binding(harness.now_ms())).await.status(), 200);

    let v1_themes = vec![theme("t-1", "반도체", &["005930", "000660"]), theme("t-2", "로봇", &["277810"])];
    let v1_body = publish_body(0, v1_themes.clone(), Some("초기 게시")).await;

    let forbidden = reader.send(Method::PUT, "/v1/heatmap/catalog", &v1_body).await;
    assert_eq!(error_code(forbidden).await, (403, "catalog_forbidden".to_owned()));
    assert_eq!(harness.store.heatmap_catalog().await.unwrap(), HeatmapCatalog::empty());
    assert!(harness.store.heatmap_catalog_versions().await.unwrap().is_empty());

    let bad_origin = editor.send_from(Method::PUT, "/v1/heatmap/catalog", &v1_body, "https://evil.example").await;
    assert_eq!(error_code(bad_origin).await, (403, "forbidden".to_owned()));

    let bad_payloads = [
        publish_body(0, vec![theme("t-1", "지수금지", &["IDX:001"])], None).await,
        publish_body(0, vec![theme("t-1", "중복", &["005930"]), theme("t-2", "중복", &["000660"])], None).await,
        publish_body(0, vec![theme("t-1", "같은종목", &["005930", "005930"])], None).await,
        publish_body(0, vec![theme("t-1", "초과", &(0..61).map(|i| format!("{i:06}")).collect::<Vec<_>>().iter().map(String::as_str).collect::<Vec<_>>())], None).await,
        publish_body(0, v1_themes.clone(), Some(&"가".repeat(41))).await,
        publish_body(-1, v1_themes.clone(), None).await,
        r#"{"baseVersion":0,"themes":[],"unexpected":1}"#.to_owned(),
    ];
    for payload in bad_payloads {
        let refused = editor.send(Method::PUT, "/v1/heatmap/catalog", &payload).await;
        assert_eq!(error_code(refused).await, (400, "invalid_request".to_owned()), "{payload}");
    }
    let oversized = format!(r#"{{"baseVersion":0,"themes":[],"note":"{}"}}"#, "a".repeat(MAX_CATALOG_BODY_BYTES + 1));
    let too_big = editor.send(Method::PUT, "/v1/heatmap/catalog", &oversized).await;
    assert_eq!(error_code(too_big).await, (413, "payload_too_large".to_owned()));
    assert_eq!(harness.store.heatmap_catalog().await.unwrap(), HeatmapCatalog::empty());
    assert!(harness.store.heatmap_catalog_versions().await.unwrap().is_empty());

    let published = editor.send(Method::PUT, "/v1/heatmap/catalog", &v1_body).await;
    assert_eq!(published.status(), 200);
    assert_eq!(published.headers().get("etag").and_then(|v| v.to_str().ok()), Some("\"c1\""));
    let v1: HeatmapCatalog = published.json().await.unwrap();
    assert_eq!(v1, HeatmapCatalog { version: 1, updated_at_ms: harness.now_ms(), themes: v1_themes.clone() });

    let stale = editor.send(Method::PUT, "/v1/heatmap/catalog", &publish_body(0, vec![theme("t-3", "전력", &["267260"])], None).await).await;
    assert_eq!(stale.status(), 409);
    let conflict: CatalogConflict = stale.json().await.unwrap();
    assert_eq!(conflict, CatalogConflict { code: "version_conflict".to_owned(), latest: v1.clone() });
    assert_eq!(harness.store.heatmap_catalog_versions().await.unwrap().len(), 1);

    let v2_themes = vec![theme("t-1", "반도체", &["005930", "042700"]), theme("t-3", "전력", &["267260"])];
    let v2_response = editor.send(Method::PUT, "/v1/heatmap/catalog", &publish_body(1, v2_themes.clone(), Some("  2차 정리  ")).await).await;
    assert_eq!(v2_response.status(), 200);
    assert_eq!(v2_response.headers().get("etag").and_then(|v| v.to_str().ok()), Some("\"c2\""));
    let v2: HeatmapCatalog = v2_response.json().await.unwrap();
    assert_eq!(v2.version, 2);

    let reader_v2: HeatmapCatalog = reader.get_signed("/v1/heatmap/catalog", &[("if-none-match", "\"c1\"".to_owned())]).await.json().await.unwrap();
    assert_eq!(reader_v2, v2);
    assert_eq!(reader.get_signed("/v1/heatmap/catalog", &[("if-none-match", "\"c2\"".to_owned())]).await.status(), 304);

    let reader_changes_after: DocumentChanges = reader.get(&format!("{editor_base}/v1/document-changes")).await.json().await.unwrap();
    assert_eq!(reader_changes_after.head, reader_changes_before.head);
    let reader_doc: serde_json::Value = reader.get(&format!("{editor_base}/v1/documents/heatmap_themes/main")).await.json().await.unwrap();
    assert_eq!(reader_doc["body"]["themes"][0]["name"], "내 테마");

    let page: AuditPage = editor.get(&format!("{editor_base}/v1/audit")).await.json().await.unwrap();
    assert_eq!(verify_chain(AuditHash::GENESIS, 0, &page.records).unwrap(), page.head_hash);
    let catalog_events: Vec<AuditEvent> = page
        .records
        .iter()
        .map(|record| record.entry().unwrap().event)
        .filter(|event| matches!(event, AuditEvent::HeatmapCatalogPublished { .. }))
        .collect();
    assert_eq!(
        catalog_events,
        vec![
            AuditEvent::HeatmapCatalogPublished { version: 1, themes: 2, symbols: 3, added: 2, removed: 0, changed: 0 },
            AuditEvent::HeatmapCatalogPublished { version: 2, themes: 2, symbols: 3, added: 1, removed: 1, changed: 1 },
        ]
    );

    let versions = harness.store.heatmap_catalog_versions().await.unwrap();
    assert_eq!(versions.len(), 2);
    assert_eq!((versions[0].version, versions[0].via, versions[0].published_by, versions[0].note.as_deref()), (1, CatalogPublishVia::Session, Some(editor_account), Some("초기 게시")));
    assert_eq!((versions[0].added, versions[0].removed, versions[0].changed), (2, 0, 0));
    assert_eq!((versions[1].version, versions[1].via, versions[1].published_by, versions[1].note.as_deref()), (2, CatalogPublishVia::Session, Some(editor_account), Some("2차 정리")));
    assert_eq!((versions[1].added, versions[1].removed, versions[1].changed), (1, 1, 1));

    assert_eq!(editor.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(harness.store.heatmap_catalog().await.unwrap(), v2);
    let versions_after_delete = harness.store.heatmap_catalog_versions().await.unwrap();
    assert_eq!(versions_after_delete.len(), 2);
    assert!(versions_after_delete.iter().all(|row| row.published_by.is_none()));
}

#[tokio::test]
async fn internal_catalog_routes_require_dedicated_catalog_token_and_record_cli_history() {
    let disabled = Harness::start().await;
    let client = reqwest::Client::new();
    let no_token_get = client.get(format!("{}/internal/v1/heatmap/catalog", disabled.base)).send().await.unwrap();
    assert_eq!(error_code(no_token_get).await, (404, "not_found".to_owned()));
    let no_token_put = client
        .put(format!("{}/internal/v1/heatmap/catalog", disabled.base))
        .header("authorization", format!("Bearer {CATALOG_TOKEN}"))
        .body(publish_body(0, vec![theme("t-1", "반도체", &["005930"])], None).await)
        .send()
        .await
        .unwrap();
    assert_eq!(error_code(no_token_put).await, (404, "not_found".to_owned()));
    assert!(disabled.store.heatmap_catalog_versions().await.unwrap().is_empty());

    let harness = Harness::start_with(Options { catalog_token: Some(CATALOG_TOKEN.to_owned()), ..Options::default() }).await;
    let mut user = harness.login("google", "user").await;
    let audit_before: AuditPage = user.get(&format!("{}/v1/audit", harness.base)).await.json().await.unwrap();

    let url = format!("{}/internal/v1/heatmap/catalog", harness.base);
    let payload = publish_body(0, vec![theme("t-1", "반도체", &["005930"])], Some("CLI 시드")).await;
    for bad_header in [None, Some(format!("Bearer {INTERNAL_TOKEN}")), Some("Bearer wrong-token".to_owned())] {
        let mut req = client.put(&url).body(payload.clone());
        if let Some(value) = bad_header {
            req = req.header("authorization", value);
        }
        assert_eq!(error_code(req.send().await.unwrap()).await, (401, "unauthorized".to_owned()));
    }
    assert_eq!(harness.store.heatmap_catalog().await.unwrap(), HeatmapCatalog::empty());

    let initial = client.get(&url).header("authorization", format!("Bearer {CATALOG_TOKEN}")).send().await.unwrap();
    assert_eq!(initial.status(), 200);
    assert_eq!(initial.json::<HeatmapCatalog>().await.unwrap(), HeatmapCatalog::empty());

    let written = client
        .put(&url)
        .header("authorization", format!("Bearer {CATALOG_TOKEN}"))
        .header("content-type", "application/json")
        .body(payload)
        .send()
        .await
        .unwrap();
    assert_eq!(written.status(), 200);
    assert_eq!(written.headers().get("etag").and_then(|v| v.to_str().ok()), Some("\"c1\""));
    let catalog: HeatmapCatalog = written.json().await.unwrap();
    assert_eq!(catalog.version, 1);

    let not_modified = client
        .get(&url)
        .header("authorization", format!("Bearer {CATALOG_TOKEN}"))
        .header("if-none-match", "\"c1\"")
        .send()
        .await
        .unwrap();
    assert_eq!(not_modified.status(), 304);

    let conflict = client
        .put(&url)
        .header("authorization", format!("Bearer {CATALOG_TOKEN}"))
        .body(publish_body(0, vec![theme("t-2", "전력", &["267260"])], None).await)
        .send()
        .await
        .unwrap();
    assert_eq!(conflict.status(), 409);
    assert_eq!(conflict.json::<CatalogConflict>().await.unwrap().latest, catalog);

    let versions = harness.store.heatmap_catalog_versions().await.unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!((versions[0].version, versions[0].via, versions[0].published_by, versions[0].note.as_deref()), (1, CatalogPublishVia::Cli, None, Some("CLI 시드")));

    let audit_after: AuditPage = user.get(&format!("{}/v1/audit", harness.base)).await.json().await.unwrap();
    assert_eq!(audit_after.head_seq, audit_before.head_seq);
}

#[tokio::test]
async fn catalog_history_rejects_every_mutation_except_nulling_a_deleted_publisher() {
    let harness = Harness::start().await;
    let Some(url) = harness.database.postgres_url() else { return };
    let mut editor = harness.login("google", "editor").await;
    let editor_view: SessionView = editor.get(&format!("{}/v1/session", harness.base)).await.json().await.unwrap();

    let pool = sqlx::PgPool::connect(url).await.unwrap();
    let account = editor_view.account.as_bytes().to_vec();
    sqlx::query("INSERT INTO heatmap_catalog_versions (version, body, published_at_ms, published_by, via, note, added, removed, changed) VALUES (1, '{}', 1, $1, 'session', 'n', 0, 0, 0)")
        .bind(&account)
        .execute(&pool)
        .await
        .unwrap();
    for statement in [
        "UPDATE heatmap_catalog_versions SET body = 'x'",
        "UPDATE heatmap_catalog_versions SET note = 'x'",
        "UPDATE heatmap_catalog_versions SET published_by = NULL",
        "DELETE FROM heatmap_catalog_versions",
        "TRUNCATE heatmap_catalog_versions",
    ] {
        assert!(sqlx::query(statement).execute(&pool).await.is_err(), "{statement}");
    }
    assert_eq!(editor.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    let remaining: (i64, Option<Vec<u8>>) = sqlx::query_as("SELECT version, published_by FROM heatmap_catalog_versions").fetch_one(&pool).await.unwrap();
    assert_eq!(remaining, (1, None));
    assert!(sqlx::query("DELETE FROM heatmap_catalog_versions").execute(&pool).await.is_err());
    pool.close().await;
}
