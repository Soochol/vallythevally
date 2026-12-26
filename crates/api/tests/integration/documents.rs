use crate::common;

use common::{Browser, Harness, answer, switched_from_alice_to_bob};
use contract::documents::{MAX_ACCOUNT_DOCUMENTS, MAX_SIMILAR_PATTERNS, DocumentChange, DocumentChanges, DocumentConflict, DocumentKind, StoredDocument};
use contract::session::ApiErrorBody;
use reqwest::Method;
use serde_json::{Value, json};
use std::time::Duration;

async fn put(browser: &mut Browser, path: &str, read_version: i64, body: Value) -> reqwest::Response {
    browser.send(Method::PUT, path, &json!({"readVersion": read_version, "body": body}).to_string()).await
}

async fn written(response: reqwest::Response) -> StoredDocument {
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

async fn conflict(response: reqwest::Response) -> DocumentConflict {
    assert_eq!(response.status(), 409);
    response.json().await.unwrap()
}

async fn error_code(response: reqwest::Response) -> (u16, String) {
    let status = response.status().as_u16();
    (status, response.json::<ApiErrorBody>().await.unwrap().code)
}

async fn get(browser: &mut Browser, path: &str) -> reqwest::Response {
    let url = format!("{}{path}", browser.base);
    browser.get(&url).await
}

async fn changes(browser: &mut Browser, query: &str) -> DocumentChanges {
    get(browser, &format!("/v1/document-changes{query}")).await.json().await.unwrap()
}

#[tokio::test]
async fn one_account_cannot_reach_another_accounts_documents() {
    let harness = Harness::start().await;
    let mut alice = harness.login("google", "alice").await;
    let mut bob = harness.login("naver", "bob").await;
    let paths = [
        ("/v1/documents/settings/main", json!({"owner": "alice"})),
        ("/v1/documents/layouts/home", json!({"owner": "alice"})),
        ("/v1/documents/watchlists/main", json!({"owner": "alice"})),
        ("/v1/documents/screens/main", json!({"owner": "alice"})),
        ("/v1/documents/heatmap_themes/main", json!({"themes": [{"id": "t1", "name": "alice", "symbols": ["005930"]}], "revision": 1})),
    ];
    for (path, body) in &paths {
        written(put(&mut alice, path, 0, body.clone()).await).await;
    }
    let drawing = alice.send(Method::PATCH, "/v1/documents/drawings/005930", &json!({"ops": [{"op": "put", "itemId": "line1", "item": {"owner": "alice"}}]}).to_string()).await;
    assert_eq!(drawing.status(), 200);

    for path in paths.iter().map(|(path, _)| *path).chain(["/v1/documents/drawings/005930"]) {
        assert_eq!(error_code(get(&mut bob, path).await).await, (404, "document_not_found".to_owned()), "{path}");
    }
    for kind in DocumentKind::ALL {
        let listed: Vec<StoredDocument> = get(&mut bob, &format!("/v1/documents/{}", kind.wire_name())).await.json().await.unwrap();
        assert!(listed.is_empty());
    }
    assert_eq!(changes(&mut bob, "").await.changes, vec![]);
    let removal = bob.send(Method::DELETE, "/v1/documents/layouts/home", r#"{"readVersion":1}"#).await;
    assert_eq!(removal.status(), 409);
    let own = written(put(&mut bob, "/v1/documents/settings/main", 0, json!({"owner": "bob"})).await).await;
    assert_eq!(own.version, 1);
    let smuggled = bob.send(Method::PUT, "/v1/documents/settings/main", r#"{"readVersion":1,"body":{},"accountId":"x"}"#).await;
    assert_eq!(error_code(smuggled).await, (400, "invalid_request".to_owned()));

    let alice_settings: StoredDocument = get(&mut alice, "/v1/documents/settings/main").await.json().await.unwrap();
    assert_eq!((alice_settings.version, alice_settings.body), (1, Some(json!({"owner": "alice"}))));
    assert_eq!(changes(&mut alice, "").await.changes.len(), 6);
    assert_eq!(changes(&mut bob, "").await.changes.len(), 1);
}

#[tokio::test]
async fn a_screen_opened_by_another_account_cannot_reach_the_signed_in_documents() {
    let harness = Harness::start().await;
    let (mut browser, alice, bob) = switched_from_alice_to_bob(&harness).await;
    let path = "/v1/documents/settings/main";
    written(put(&mut browser, path, 0, json!({"owner": "bob"})).await).await;

    let refused = (409, "account_changed".to_owned());
    let overwrite = json!({"readVersion": 1, "body": {"owner": "alice"}}).to_string();
    assert_eq!(answer(browser.send_for_screen(Method::PUT, path, &overwrite, &alice).await).await, refused);
    let patch = json!({"ops": [{"op": "put", "itemId": "a", "item": {"owner": "alice"}}]}).to_string();
    assert_eq!(answer(browser.send_for_screen(Method::PATCH, "/v1/documents/drawings/005930", &patch, &alice).await).await, refused);
    assert_eq!(answer(browser.send_for_screen(Method::DELETE, path, r#"{"readVersion":1}"#, &alice).await).await, refused);
    for read in [path, "/v1/documents/settings", "/v1/document-changes"] {
        assert_eq!(answer(browser.get_signed(read, &[("x-vally-account", alice.clone())]).await).await, refused, "{read}");
    }

    let kept: StoredDocument = get(&mut browser, path).await.json().await.unwrap();
    assert_eq!((kept.version, kept.body), (1, Some(json!({"owner": "bob"}))));
    assert_eq!(changes(&mut browser, "").await.changes.len(), 1);
    let own = json!({"readVersion": 1, "body": {"owner": "bob again"}}).to_string();
    assert_eq!(written(browser.send_for_screen(Method::PUT, path, &own, &bob).await).await.version, 2);
}

#[tokio::test]
async fn a_write_without_a_screen_account_goes_to_the_session_account() {
    let harness = Harness::start().await;
    let (mut browser, _, _) = switched_from_alice_to_bob(&harness).await;
    let saved = written(put(&mut browser, "/v1/documents/settings/main", 0, json!({"owner": "old web"})).await).await;
    assert_eq!(saved.version, 1);
}

async fn session_of(browser: &mut Browser) -> Value {
    get(browser, "/v1/session").await.json().await.unwrap()
}

#[tokio::test]
async fn a_screen_opened_by_another_account_cannot_delete_the_signed_in_account() {
    let harness = Harness::start().await;
    let (mut browser, alice, bob) = switched_from_alice_to_bob(&harness).await;

    assert_eq!(answer(browser.send_for_screen(Method::DELETE, "/v1/account", "{}", &alice).await).await, (409, "account_changed".to_owned()));

    assert_eq!(session_of(&mut browser).await["account"], bob.as_str());
}

#[tokio::test]
async fn a_screen_opened_by_another_account_cannot_rename_the_signed_in_account() {
    let harness = Harness::start().await;
    let (mut browser, alice, _) = switched_from_alice_to_bob(&harness).await;
    let before = session_of(&mut browser).await["chosenNickname"].clone();

    let rename = json!({"nickname": "앨리스의이름"}).to_string();
    assert_eq!(answer(browser.send_for_screen(Method::PUT, "/v1/profile/nickname", &rename, &alice).await).await, (409, "account_changed".to_owned()));

    assert_eq!(session_of(&mut browser).await["chosenNickname"], before);
}

#[tokio::test]
async fn a_screen_opened_by_another_account_cannot_sign_out_the_signed_in_accounts_other_devices() {
    let harness = Harness::start().await;
    let (mut browser, alice, bob) = switched_from_alice_to_bob(&harness).await;
    let mut other_device = harness.login("naver", "bob").await;

    assert_eq!(answer(browser.send_for_screen(Method::POST, "/v1/session/logout-others", "{}", &alice).await).await, (409, "account_changed".to_owned()));

    assert_eq!(session_of(&mut other_device).await["account"], bob.as_str());
}

#[tokio::test]
async fn account_requests_without_a_screen_account_go_to_the_session_account() {
    let harness = Harness::start().await;
    let (mut browser, _, _) = switched_from_alice_to_bob(&harness).await;
    let mut other_device = harness.login("naver", "bob").await;

    let renamed = browser.send(Method::PUT, "/v1/profile/nickname", &json!({"nickname": "밥의이름"}).to_string()).await;
    assert_eq!(renamed.status(), 200);
    assert_eq!(session_of(&mut browser).await["chosenNickname"], "밥의이름");
    assert_eq!(browser.post("/v1/session/logout-others", "{}").await.status(), 204);
    let session = format!("{}/v1/session", harness.base);
    assert_eq!(other_device.get(&session).await.status(), 401);
    assert_eq!(browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    assert_eq!(browser.get(&session).await.status(), 401);
}

#[tokio::test]
async fn a_malformed_screen_account_is_refused_without_writing() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "alice").await;
    let path = "/v1/documents/settings/main";
    let body = json!({"readVersion": 0, "body": {}}).to_string();
    for malformed in ["", "not an account"] {
        assert_eq!(answer(browser.send_for_screen(Method::PUT, path, &body, malformed).await).await, (400, "invalid_request".to_owned()), "{malformed:?}");
    }
    assert_eq!(error_code(get(&mut browser, path).await).await, (404, "document_not_found".to_owned()));
}

#[tokio::test]
async fn a_write_with_a_stale_version_gets_409_and_the_latest_body() {
    let harness = Harness::start().await;
    let mut laptop = harness.login("google", "writer").await;
    let mut phone = harness.login("google", "writer").await;
    let first = written(put(&mut laptop, "/v1/documents/layouts/main-screen", 0, json!({"windows": 1})).await).await;
    assert_eq!(first.version, 1);
    let lost = conflict(put(&mut phone, "/v1/documents/layouts/main-screen", 0, json!({"windows": 9})).await).await;
    assert_eq!(lost.code, "version_conflict");
    assert_eq!(lost.latest.as_ref().map(|latest| (latest.version, latest.body.clone())), Some((1, Some(json!({"windows": 1})))));
    let second = written(put(&mut phone, "/v1/documents/layouts/main-screen", 1, json!({"windows": 2})).await).await;
    assert_eq!(second.version, 2);
    let stale = conflict(put(&mut laptop, "/v1/documents/layouts/main-screen", 1, json!({"windows": 3})).await).await;
    assert_eq!(stale.latest.map(|latest| (latest.version, latest.body)), Some((2, Some(json!({"windows": 2})))));
    let missing = conflict(put(&mut laptop, "/v1/documents/layouts/other", 4, json!({})).await).await;
    assert_eq!(missing.latest, None);
}

#[tokio::test]
async fn deletes_are_versioned_and_recreation_needs_the_tombstone_version() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "deleter").await;
    written(put(&mut browser, "/v1/documents/layouts/a", 0, json!({})).await).await;
    written(put(&mut browser, "/v1/documents/layouts/b", 0, json!({})).await).await;
    assert_eq!(browser.send(Method::DELETE, "/v1/documents/layouts/a", r#"{"readVersion":0}"#).await.status(), 409);
    let tombstone = written(browser.send(Method::DELETE, "/v1/documents/layouts/a", r#"{"readVersion":1}"#).await).await;
    assert_eq!((tombstone.version, tombstone.deleted, tombstone.body), (2, true, None));
    let read: StoredDocument = get(&mut browser, "/v1/documents/layouts/a").await.json().await.unwrap();
    assert!(read.deleted);
    let listed: Vec<StoredDocument> = get(&mut browser, "/v1/documents/layouts").await.json().await.unwrap();
    assert_eq!(listed.iter().map(|document| document.id.as_str()).collect::<Vec<_>>(), vec!["b"]);
    assert_eq!(error_code(browser.send(Method::DELETE, "/v1/documents/layouts/a", r#"{"readVersion":2}"#).await).await, (404, "document_not_found".to_owned()));
    conflict(put(&mut browser, "/v1/documents/layouts/a", 0, json!({})).await).await;
    assert_eq!(written(put(&mut browser, "/v1/documents/layouts/a", 2, json!({"again": true})).await).await.version, 3);
}

#[tokio::test]
async fn drawings_take_item_patches() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "artist").await;
    let path = "/v1/documents/drawings/005930";
    let patch = |base: Option<i64>, ops: Value| match base {
        Some(base) => json!({"baseVersion": base, "ops": ops}).to_string(),
        None => json!({"ops": ops}).to_string(),
    };
    let first = written(browser.send(Method::PATCH, path, &patch(None, json!([{"op": "put", "itemId": "a", "item": {"x": 1}}, {"op": "put", "itemId": "b", "item": {"x": 2}}]))).await).await;
    assert_eq!(first.version, 1);
    let second = written(browser.send(Method::PATCH, path, &patch(None, json!([{"op": "remove", "itemId": "a"}, {"op": "put", "itemId": "c", "item": {"x": 3}}]))).await).await;
    assert_eq!((second.version, second.body), (2, Some(json!({"items": {"b": {"x": 2}, "c": {"x": 3}}}))));
    let stale = conflict(browser.send(Method::PATCH, path, &patch(Some(1), json!([{"op": "remove", "itemId": "b"}]))).await).await;
    assert_eq!(stale.latest.map(|latest| latest.version), Some(2));
    assert_eq!(written(browser.send(Method::PATCH, path, &patch(Some(2), json!([{"op": "remove", "itemId": "b"}]))).await).await.version, 3);
    let bad_item = browser.send(Method::PATCH, path, &patch(None, json!([{"op": "put", "itemId": "has space", "item": 1}]))).await;
    assert_eq!(error_code(bad_item).await.0, 400);
    let not_drawing = browser.send(Method::PATCH, "/v1/documents/settings/main", &patch(None, json!([{"op": "put", "itemId": "a", "item": 1}]))).await;
    assert_eq!(error_code(not_drawing).await.0, 400);
    let bad_symbol = browser.send(Method::PATCH, "/v1/documents/drawings/not-a-symbol", &patch(None, json!([{"op": "put", "itemId": "a", "item": 1}]))).await;
    assert_eq!(error_code(bad_symbol).await.0, 400);
    let bad_kind = put(&mut browser, "/v1/documents/secrets/main", 0, json!({})).await;
    assert_eq!(error_code(bad_kind).await.0, 404);
    let wrong_singleton = put(&mut browser, "/v1/documents/settings/other", 0, json!({})).await;
    assert_eq!(error_code(wrong_singleton).await.0, 400);
}

#[tokio::test]
async fn document_writes_need_a_session_and_the_app_origin() {
    let harness = Harness::start().await;
    let mut anonymous = harness.browser();
    assert_eq!(error_code(put(&mut anonymous, "/v1/documents/settings/main", 0, json!({})).await).await.0, 401);
    assert_eq!(error_code(get(&mut anonymous, "/v1/document-changes").await).await.0, 401);
    let mut browser = harness.login("google", "origin").await;
    let foreign = browser.send_from(Method::PUT, "/v1/documents/settings/main", r#"{"readVersion":0,"body":{}}"#, "https://evil.example").await;
    assert_eq!(error_code(foreign).await.0, 403);
}

#[tokio::test]
async fn the_change_feed_pages_by_cursor_and_keeps_the_latest_state() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "feed").await;
    written(put(&mut browser, "/v1/documents/layouts/a", 0, json!(1)).await).await;
    written(put(&mut browser, "/v1/documents/layouts/b", 0, json!(1)).await).await;
    written(put(&mut browser, "/v1/documents/layouts/a", 1, json!(2)).await).await;
    written(put(&mut browser, "/v1/documents/settings/main", 0, json!({})).await).await;
    let first = changes(&mut browser, "?limit=2").await;
    assert_eq!(first.changes.iter().map(|change| (change.id.as_str(), change.seq, change.version)).collect::<Vec<_>>(), vec![("b", 2, 1), ("a", 3, 2)]);
    assert!(first.more);
    let rest = changes(&mut browser, &format!("?after={}&limit=2", first.cursor)).await;
    assert_eq!(rest.changes.iter().map(|change| (change.kind, change.seq)).collect::<Vec<_>>(), vec![(DocumentKind::Settings, 4)]);
    assert!(!rest.more);
    assert_eq!(changes(&mut browser, &format!("?after={}", rest.cursor)).await, DocumentChanges { changes: vec![], cursor: 4, more: false, head: 4, resync: false });
}

async fn next_change(response: &mut reqwest::Response, buffer: &mut String) -> DocumentChange {
    loop {
        if let Some(end) = buffer.find("\n\n") {
            let block: String = buffer.drain(..end + 2).collect();
            if let Some(data) = block.lines().find_map(|line| line.strip_prefix("data:")) {
                assert!(block.contains("event: change") || block.contains("event:change"), "{block}");
                return serde_json::from_str(data.trim()).unwrap();
            }
            continue;
        }
        let chunk = tokio::time::timeout(Duration::from_secs(5), response.chunk()).await.expect("변경을 5초 안에 받아야 한다").unwrap().unwrap();
        buffer.push_str(std::str::from_utf8(&chunk).unwrap());
    }
}

#[tokio::test]
async fn changes_are_pushed_to_the_accounts_other_devices_only() {
    let harness = Harness::start().await;
    let mut watcher = harness.login("google", "pushed").await;
    let mut writer = harness.login("google", "pushed").await;
    let mut stranger = harness.login("naver", "stranger").await;
    written(put(&mut writer, "/v1/documents/layouts/before", 0, json!(1)).await).await;
    let mut stream = get(&mut watcher, "/v1/document-events").await;
    assert_eq!(stream.status(), 200);
    assert!(stream.headers()["content-type"].to_str().unwrap().starts_with("text/event-stream"));
    let mut buffer = String::new();
    let backlog = next_change(&mut stream, &mut buffer).await;
    assert_eq!((backlog.id.as_str(), backlog.seq), ("before", 1));
    written(put(&mut stranger, "/v1/documents/layouts/before", 0, json!("stranger")).await).await;
    written(put(&mut writer, "/v1/documents/settings/main", 0, json!({"theme": "dark"})).await).await;
    let pushed = next_change(&mut stream, &mut buffer).await;
    assert_eq!((pushed.kind, pushed.id.as_str(), pushed.seq, pushed.version), (DocumentKind::Settings, "main", 2, 1));

    let mut resumed = get(&mut watcher, "/v1/document-events?after=1").await;
    let mut resumed_buffer = String::new();
    assert_eq!(next_change(&mut resumed, &mut resumed_buffer).await.seq, 2);
}

#[tokio::test]
async fn deleting_the_account_removes_its_documents() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "gone").await;
    written(put(&mut browser, "/v1/documents/settings/main", 0, json!({})).await).await;
    assert_eq!(browser.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    let mut again = harness.login("google", "gone").await;
    assert_eq!(error_code(get(&mut again, "/v1/documents/settings/main").await).await.0, 404);
    assert!(changes(&mut again, "").await.changes.is_empty());
}

#[tokio::test]
async fn changes_written_through_one_api_instance_reach_streams_on_another() {
    let harness = Harness::start().await;
    let mut writer = harness.login("google", "replicas").await;
    let mut watcher = writer.on(harness.second_instance_base().await);
    let mut stream = get(&mut watcher, "/v1/document-events").await;
    assert_eq!(stream.status(), 200);
    written(put(&mut writer, "/v1/documents/watchlists/main", 0, json!({"lists": []})).await).await;
    let mut buffer = String::new();
    let pushed = next_change(&mut stream, &mut buffer).await;
    assert_eq!((pushed.kind, pushed.seq), (DocumentKind::Watchlists, 1));
}

#[tokio::test]
async fn an_open_stream_stops_once_its_session_is_logged_out() {
    let harness = Harness::start().await;
    let mut watcher = harness.login("google", "leaving").await;
    let mut writer = harness.login("google", "leaving").await;
    let mut stream = get(&mut watcher, "/v1/document-events").await;
    assert_eq!(stream.status(), 200);
    assert_eq!(watcher.post("/v1/session/logout", "{}").await.status(), 204);
    written(put(&mut writer, "/v1/documents/settings/main", 0, json!({"secret-ish": "layout name"})).await).await;
    let mut seen = String::new();
    while let Ok(Some(chunk)) = tokio::time::timeout(Duration::from_secs(5), stream.chunk()).await.expect("스트림이 5초 안에 끝나야 한다") {
        seen.push_str(std::str::from_utf8(&chunk).unwrap());
    }
    assert!(!seen.contains("event: change"), "{seen}");
}

#[tokio::test]
async fn a_cursor_past_the_head_still_receives_new_changes() {
    let harness = Harness::start().await;
    let mut watcher = harness.login("google", "ahead").await;
    let mut writer = harness.login("google", "ahead").await;
    let mut stream = get(&mut watcher, "/v1/document-events?after=1000").await;
    assert_eq!(changes(&mut watcher, "?after=1000").await, DocumentChanges { changes: vec![], cursor: 0, more: false, head: 0, resync: false });
    written(put(&mut writer, "/v1/documents/settings/main", 0, json!({})).await).await;
    let mut buffer = String::new();
    assert_eq!(next_change(&mut stream, &mut buffer).await.seq, 1);
}

async fn seed_layout_documents(store: &common::TestStore, account: contract::ticket::AccountId, ids: std::ops::Range<usize>, body: &str) {
    let count = i64::try_from(ids.len()).unwrap();
    if count == 0 {
        return;
    }
    let start = i64::try_from(ids.start).unwrap();
    let end = i64::try_from(ids.end - 1).unwrap();
    let size = i64::try_from(body.len()).unwrap();
    let pool = sqlx::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(store.database.sqlite_path().unwrap()).foreign_keys(true).busy_timeout(Duration::from_secs(5))).await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    let base_seq: i64 = sqlx::query_scalar("SELECT document_seq FROM accounts WHERE id = $1").bind(account.as_bytes().as_slice()).fetch_one(&mut *tx).await.unwrap();
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT $2 UNION ALL SELECT i + 1 FROM n WHERE i < $3) INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) SELECT $1, 'layouts', 'l' || i, 1, 0, $4, $5, $6 + (i - $2) + 1, 0 FROM n",
    )
    .bind(account.as_bytes().as_slice())
    .bind(start)
    .bind(end)
    .bind(body)
    .bind(size)
    .bind(base_seq)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("UPDATE accounts SET document_seq = document_seq + $1, document_bytes = document_bytes + $2, document_count = document_count + $1 WHERE id = $3")
        .bind(count)
        .bind(count * size)
        .bind(account.as_bytes().as_slice())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    pool.close().await;
}

#[tokio::test]
async fn a_full_account_reclaims_its_oldest_tombstones_for_new_documents_and_stays_bounded() {
    use api::documents::Mutation;
    use api::store::{DocumentOutcome, IdentityEntry, TermsVersion};
    use contract::session::LoginProvider;
    let store = common::fresh_store().await;
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, "many", 0, 10, &terms).await.unwrap() else { panic!() };
    let first = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert!(matches!(first, DocumentOutcome::Written(_)));
    let removed = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Delete { read_version: 1 }, 0).await.unwrap();
    assert!(matches!(removed, DocumentOutcome::Written(_)));
    seed_layout_documents(&store, account, 1..MAX_ACCOUNT_DOCUMENTS - 1, "{}").await;
    let last_id = format!("l{}", MAX_ACCOUNT_DOCUMENTS - 1);
    let last = store.mutate_document(account, DocumentKind::Layouts, &last_id, Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert!(matches!(last, DocumentOutcome::Written(_)));
    let reclaimed = store.mutate_document(account, DocumentKind::Layouts, "one-more", Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert!(matches!(reclaimed, DocumentOutcome::Written(_)), "지운 문서의 자리는 새 문서가 다시 쓴다");
    assert_eq!(store.document(account, DocumentKind::Layouts, "l0").await.unwrap(), None);
    let full = store.mutate_document(account, DocumentKind::Layouts, "another", Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert_eq!(full, DocumentOutcome::AccountFull, "살아 있는 문서가 가득 차면 여전히 막는다");
    assert_eq!(store.documents(account, DocumentKind::Layouts).await.unwrap().len(), MAX_ACCOUNT_DOCUMENTS);
}

#[tokio::test]
async fn a_cursor_older_than_a_reclaimed_tombstone_must_resync_and_a_stale_write_to_it_is_refused() {
    use api::documents::Mutation;
    use api::store::{DocumentOutcome, IdentityEntry, TermsVersion};
    use contract::session::LoginProvider;
    let store = common::fresh_store().await;
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, "watermark", 0, 10, &terms).await.unwrap() else { panic!() };
    let first = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert!(matches!(first, DocumentOutcome::Written(_)));
    seed_layout_documents(&store, account, 1..MAX_ACCOUNT_DOCUMENTS - 1, "{}").await;
    let last_id = format!("l{}", MAX_ACCOUNT_DOCUMENTS - 1);
    let last = store.mutate_document(account, DocumentKind::Layouts, &last_id, Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert!(matches!(last, DocumentOutcome::Written(_)));
    let removed = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Delete { read_version: 1 }, 0).await.unwrap();
    assert!(matches!(removed, DocumentOutcome::Written(_)));
    let before = store.changes(account, MAX_ACCOUNT_DOCUMENTS as i64, 5).await.unwrap();
    assert!(!before.resync);
    assert!(before.changes.iter().any(|change| change.id == "l0" && change.deleted), "회수 전 오래된 커서는 삭제 표시를 받는다");
    let reclaimed = store.mutate_document(account, DocumentKind::Layouts, "one-more", Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert!(matches!(reclaimed, DocumentOutcome::Written(_)));
    assert_eq!(store.document(account, DocumentKind::Layouts, "l0").await.unwrap(), None);
    let stale = store.changes(account, MAX_ACCOUNT_DOCUMENTS as i64, 5).await.unwrap();
    assert!(stale.resync, "회수된 삭제 표시보다 오래된 커서는 다시 받아야 한다");
    assert!(stale.changes.is_empty());
    assert_eq!(stale.cursor, stale.head);
    let caught_up = store.changes(account, stale.head, 5).await.unwrap();
    assert!(!caught_up.resync);
    let revived = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Put { read_version: 2, body: json!({"back": true}) }, 0).await.unwrap();
    assert_eq!(revived, DocumentOutcome::Gone, "회수된 삭제 문서를 옛 버전으로 되살리지 않는다");
    let deleted_again = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Delete { read_version: 2 }, 0).await.unwrap();
    assert_eq!(deleted_again, DocumentOutcome::Gone);
    assert_eq!(store.document(account, DocumentKind::Layouts, "l0").await.unwrap(), None);
}

#[tokio::test]
async fn a_recreated_reclaimed_id_starts_above_every_version_a_device_could_have_read() {
    use api::documents::Mutation;
    use api::store::{DocumentOutcome, IdentityEntry, TermsVersion};
    use contract::session::LoginProvider;
    let store = common::fresh_store().await;
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, "restart", 0, 10, &terms).await.unwrap() else { panic!() };
    for id in ["l0", "l1"] {
        let outcome = store.mutate_document(account, DocumentKind::Layouts, id, Mutation::Put { read_version: 0, body: json!({"by": "x-old"}) }, 0).await.unwrap();
        assert!(matches!(outcome, DocumentOutcome::Written(_)), "{id}");
    }
    seed_layout_documents(&store, account, 2..MAX_ACCOUNT_DOCUMENTS - 1, r#"{"by":"x-old"}"#).await;
    let last_id = format!("l{}", MAX_ACCOUNT_DOCUMENTS - 1);
    let last = store.mutate_document(account, DocumentKind::Layouts, &last_id, Mutation::Put { read_version: 0, body: json!({"by": "x-old"}) }, 0).await.unwrap();
    assert!(matches!(last, DocumentOutcome::Written(_)));
    let removed = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Delete { read_version: 1 }, 0).await.unwrap();
    assert!(matches!(removed, DocumentOutcome::Written(_)));
    let reclaimed = store.mutate_document(account, DocumentKind::Layouts, "one-more", Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert!(matches!(reclaimed, DocumentOutcome::Written(_)));
    assert_eq!(store.document(account, DocumentKind::Layouts, "l0").await.unwrap(), None);
    let removed = store.mutate_document(account, DocumentKind::Layouts, "l1", Mutation::Delete { read_version: 1 }, 0).await.unwrap();
    assert!(matches!(removed, DocumentOutcome::Written(_)));

    let DocumentOutcome::Written(recreated) = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Put { read_version: 0, body: json!({"by": "y-new"}) }, 0).await.unwrap() else { panic!() };
    assert!(recreated.version > 2, "회수 전에 읽을 수 있던 버전 {} 위에서 시작해야 한다", recreated.version);
    let stale = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Put { read_version: 1, body: json!({"by": "x-stale"}) }, 0).await.unwrap();
    assert!(matches!(stale, DocumentOutcome::Conflict(Some(_))), "{stale:?}");
    assert_eq!(store.document(account, DocumentKind::Layouts, "l0").await.unwrap().unwrap().body, Some(json!({"by": "y-new"})));
    let next = store.mutate_document(account, DocumentKind::Layouts, "l0", Mutation::Put { read_version: recreated.version, body: json!({"by": "y-next"}) }, 0).await.unwrap();
    assert!(matches!(next, DocumentOutcome::Written(written) if written.version == recreated.version + 1));
}

#[tokio::test]
async fn a_shutdown_ends_open_event_streams_so_the_server_can_stop() {
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let harness = Harness::start_with(common::Options { shutdown: Some(shutdown), ..common::Options::default() }).await;
    let mut watcher = harness.login("google", "stopping").await;
    let mut stream = get(&mut watcher, "/v1/document-events").await;
    assert_eq!(stream.status(), 200);
    stop.send(true).unwrap();
    while let Ok(Some(_)) = tokio::time::timeout(Duration::from_secs(5), stream.chunk()).await.expect("종료 신호 뒤 5초 안에 스트림이 끝나야 한다") {}
    tokio::time::timeout(Duration::from_secs(5), harness.server).await.expect("열린 스트림이 있어도 서버가 멈춰야 한다").unwrap();
}

#[tokio::test]
async fn personal_heatmap_themes_put_validates_theme_rules() {
    let harness = Harness::start().await;
    let mut alice = harness.login("google", "themes-validator").await;
    let path = "/v1/documents/heatmap_themes/main";

    let valid = json!({"themes": [{"id": "t-1", "name": "반도체", "symbols": ["005930", "000660"]}], "revision": 1});
    let stored = written(put(&mut alice, path, 0, valid.clone()).await).await;
    assert_eq!(stored.version, 1);

    let too_many_symbols: Vec<String> = (0..61).map(|i| format!("{i:06}")).collect();
    let invalid_bodies = [
        json!({"owner": "alice"}),
        json!({"themes": [{"id": "t-1", "name": "반도체", "symbols": ["IDX:001"]}], "revision": 2}),
        json!({"themes": [{"id": "t-1", "name": "반도체", "symbols": ["005930"]}, {"id": "t-2", "name": "반도체", "symbols": ["000660"]}], "revision": 2}),
        json!({"themes": [{"id": "t-1", "name": "반도체", "symbols": ["005930", "005930"]}], "revision": 2}),
        json!({"themes": [{"id": "t-1", "name": "초과", "symbols": too_many_symbols}], "revision": 2}),
    ];
    for bad in invalid_bodies {
        let refused = put(&mut alice, path, 1, bad.clone()).await;
        assert_eq!(error_code(refused).await, (400, "invalid_request".to_owned()), "{bad}");
    }

    let untouched: StoredDocument = get(&mut alice, path).await.json().await.unwrap();
    assert_eq!((untouched.version, untouched.body), (1, Some(valid)));

    let cleared = written(put(&mut alice, path, 1, json!({"themes": [], "revision": 2})).await).await;
    assert_eq!(cleared.version, 2);
}

fn similar_pattern(id: &str) -> serde_json::Value {
    let feature = json!({"body": 0.5, "upperTail": 0.1, "lowerTail": 0.1, "gap": 0.0, "volRatio": 0.2, "ma5Dist": 0.3, "ma20Dist": 0.6, "dir": "up"});
    let frame = json!({"alignment": "full_bullish", "slope20": "up", "slope60": "up", "position": "above5"});
    let filters = json!({"align": true, "pos": false, "dtw": false, "vol": "off", "slope": "off", "slope60": false, "barPosition": false, "dir": "all", "period": "all", "scope": "all"});
    json!({
        "id": id,
        "name": "눌림",
        "memo": "",
        "tags": [],
        "ref": {"code": "005930", "name": "삼성전자", "start": "2026-10-01", "end": "2026-10-05", "market": "kospi", "barCount": 3, "features": [feature, feature, feature], "frame": frame, "bars": [], "coreStartIndex": 0},
        "filters": filters,
        "bookmarks": [],
        "snapshot": [],
        "savedLastDay": "2026-10-05",
        "revision": 5
    })
}

#[tokio::test]
async fn a_similar_pattern_with_a_wrong_shaped_body_is_refused_while_the_full_shape_is_kept() {
    let harness = Harness::start().await;
    let mut alice = harness.login("google", "alice").await;
    for bad in [json!({"id": "p1", "name": "눌림", "revision": 5}), json!("text"), json!([]), json!({"name": "x", "memo": "", "tags": "no", "ref": {}, "filters": {}, "bookmarks": [], "snapshot": []})] {
        assert_eq!(error_code(put(&mut alice, "/v1/documents/similar_patterns/p1", 0, bad).await).await, (400, "invalid_request".to_owned()));
    }
    let listed: Vec<StoredDocument> = get(&mut alice, "/v1/documents/similar_patterns").await.json().await.unwrap();
    assert!(listed.is_empty());
    let pattern = similar_pattern("p1");
    assert_eq!(written(put(&mut alice, "/v1/documents/similar_patterns/p1", 0, pattern.clone()).await).await.body, Some(pattern));
}

#[tokio::test]
async fn a_similar_pattern_gets_the_same_checks_as_the_single_user_path() {
    let harness = Harness::start().await;
    let mut alice = harness.login("google", "alice-checks").await;
    let path = "/v1/documents/similar_patterns/p1";
    let mut other_id = similar_pattern("p1");
    other_id["id"] = json!("p2");
    let mut blank_name = similar_pattern("p1");
    blank_name["name"] = json!("  ");
    let mut nul_memo = similar_pattern("p1");
    nul_memo["memo"] = json!("a\u{0}b");
    let mut padded_name = similar_pattern("p1");
    padded_name["name"] = json!(" 눌림");
    let mut negative_revision = similar_pattern("p1");
    negative_revision["revision"] = json!(-1);
    for bad in [other_id, blank_name, nul_memo, padded_name, negative_revision] {
        assert_eq!(error_code(put(&mut alice, path, 0, bad).await).await, (400, "invalid_request".to_owned()));
    }
    let listed: Vec<StoredDocument> = get(&mut alice, "/v1/documents/similar_patterns").await.json().await.unwrap();
    assert!(listed.is_empty());
}

fn strategy(id: &str, revision: i64) -> Value {
    json!({"id": id, "name": "전략", "source": "buy(when=close > open)\n", "lastRun": null, "revision": revision})
}

#[tokio::test]
async fn strategies_are_per_account_documents_that_check_their_shape_and_stop_at_the_count_limit() {
    use contract::documents::MAX_STRATEGIES;
    let harness = Harness::start().await;
    let mut alice = harness.login("google", "alice").await;
    let mut bob = harness.login("naver", "bob").await;

    let saved = written(put(&mut alice, "/v1/documents/strategies/s1", 0, strategy("s1", 1)).await).await;
    assert_eq!((saved.kind, saved.version), (DocumentKind::Strategies, 1));
    assert_eq!(get(&mut alice, "/v1/documents/strategies").await.json::<Vec<StoredDocument>>().await.unwrap().len(), 1);
    assert!(get(&mut bob, "/v1/documents/strategies").await.json::<Vec<StoredDocument>>().await.unwrap().is_empty(), "다른 계정의 전략은 보이지 않는다");

    assert_eq!(error_code(put(&mut alice, "/v1/documents/strategies/s2", 0, strategy("other", 1)).await).await, (400, "invalid_request".to_owned()), "본문 id가 주소와 다르다");
    assert_eq!(error_code(put(&mut alice, "/v1/documents/strategies/s2", 0, json!({"id": "s2"})).await).await.0, 400);
    assert_eq!(error_code(put(&mut alice, "/v1/documents/strategies/a%20b", 0, strategy("a b", 1)).await).await.0, 400, "id 형식");
    let huge = json!({"id": "s3", "name": "전략", "source": "x".repeat(200 * 1024), "lastRun": null, "revision": 1});
    assert_eq!(error_code(put(&mut alice, "/v1/documents/strategies/s3", 0, huge).await).await.0, 400);

    for index in 1..MAX_STRATEGIES {
        let id = format!("n{index}");
        written(put(&mut alice, &format!("/v1/documents/strategies/{id}"), 0, strategy(&id, 1)).await).await;
    }
    assert_eq!(error_code(put(&mut alice, "/v1/documents/strategies/over", 0, strategy("over", 1)).await).await.0, 400, "201번째 전략은 받지 않는다");
    written(put(&mut alice, "/v1/documents/strategies/s1", 1, strategy("s1", 2)).await).await;
    let removed = alice.send(Method::DELETE, "/v1/documents/strategies/n1", &json!({"readVersion": 1}).to_string()).await;
    assert_eq!(removed.status(), 200);
    written(put(&mut alice, "/v1/documents/strategies/over", 0, strategy("over", 1)).await).await;
}

#[tokio::test]
async fn similar_patterns_are_per_account_documents_with_their_own_id_size_and_count_rules() {
    let harness = Harness::start().await;
    let mut alice = harness.login("google", "alice").await;
    let mut bob = harness.login("naver", "bob").await;
    let pattern = similar_pattern("p1");

    let first = written(put(&mut alice, "/v1/documents/similar_patterns/p1", 0, pattern.clone()).await).await;
    assert_eq!((first.kind, first.version, first.body), (DocumentKind::SimilarPatterns, 1, Some(pattern.clone())));
    let listed: Vec<StoredDocument> = get(&mut alice, "/v1/documents/similar_patterns").await.json().await.unwrap();
    assert_eq!(listed.iter().map(|document| document.id.as_str()).collect::<Vec<_>>(), ["p1"]);
    assert_eq!(error_code(get(&mut bob, "/v1/documents/similar_patterns/p1").await).await, (404, "document_not_found".to_owned()));
    let none: Vec<StoredDocument> = get(&mut bob, "/v1/documents/similar_patterns").await.json().await.unwrap();
    assert!(none.is_empty());

    assert_eq!(error_code(put(&mut alice, "/v1/documents/similar_patterns/bad%20id", 0, pattern.clone()).await).await, (400, "invalid_request".to_owned()));
    let too_big = json!({"memo": "x".repeat(DocumentKind::SimilarPatterns.body_limit())});
    assert_eq!(error_code(put(&mut alice, "/v1/documents/similar_patterns/big", 0, too_big).await).await.0, 400);

    let removed = alice.send(Method::DELETE, "/v1/documents/similar_patterns/p1", r#"{"readVersion":1}"#).await;
    assert!(written(removed).await.deleted);
    let after: Vec<StoredDocument> = get(&mut alice, "/v1/documents/similar_patterns").await.json().await.unwrap();
    assert!(after.is_empty());
}

#[tokio::test]
async fn an_account_keeps_at_most_the_similar_pattern_limit_of_live_patterns_and_freed_slots_reopen() {
    use api::documents::Mutation;
    use api::store::{DocumentOutcome, IdentityEntry, TermsVersion};
    use contract::session::LoginProvider;
    let store = common::fresh_store().await;
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, "patterns", 0, 10, &terms).await.unwrap() else { panic!() };
    let put_new = |id: String, read_version: i64| {
        let store = store.clone();
        async move { store.mutate_document(account, DocumentKind::SimilarPatterns, &id, Mutation::Put { read_version, body: similar_pattern(&id) }, 0).await.unwrap() }
    };
    for index in 0..MAX_SIMILAR_PATTERNS {
        assert!(matches!(put_new(format!("p{index}"), 0).await, DocumentOutcome::Written(_)), "{index}");
    }
    assert!(matches!(put_new("one-more".to_owned(), 0).await, DocumentOutcome::Invalid(_)));
    assert!(matches!(put_new("p0".to_owned(), 1).await, DocumentOutcome::Written(_)), "이미 있는 패턴은 고쳐 쓸 수 있다");
    let freed = store.mutate_document(account, DocumentKind::SimilarPatterns, "p1", Mutation::Delete { read_version: 1 }, 0).await.unwrap();
    assert!(matches!(freed, DocumentOutcome::Written(_)));
    assert!(matches!(put_new("one-more".to_owned(), 0).await, DocumentOutcome::Written(_)));
    assert!(matches!(put_new("p1".to_owned(), 2).await, DocumentOutcome::Invalid(_)), "지운 패턴을 되살리는 것도 상한을 센다");
    let layout = store.mutate_document(account, DocumentKind::Layouts, "home", Mutation::Put { read_version: 0, body: json!({}) }, 0).await.unwrap();
    assert!(matches!(layout, DocumentOutcome::Written(_)), "다른 종류는 이 상한과 무관하다");
}

fn custom_indicator(id: &str, revision: i64) -> Value {
    json!({"id": id, "name": "내 지표", "source": "plot(sma(close, 20), \"이평\")\n", "look": {"place": "price", "plots": [{"label": "이평", "color": null, "width": null, "view": null}]}, "revision": revision})
}

#[tokio::test]
async fn custom_indicators_follow_the_account_to_another_session_and_stay_hidden_from_other_accounts() {
    let harness = Harness::start().await;
    let mut first_browser = harness.login("google", "alice").await;
    let mut second_browser = harness.login("google", "alice").await;
    let mut bob = harness.login("naver", "bob").await;
    let path = "/v1/documents/custom_indicators/i1";

    let saved = written(put(&mut first_browser, path, 0, custom_indicator("i1", 1)).await).await;
    assert_eq!((saved.kind, saved.version), (DocumentKind::CustomIndicators, 1));
    let elsewhere: Vec<StoredDocument> = get(&mut second_browser, "/v1/documents/custom_indicators").await.json().await.unwrap();
    assert_eq!(elsewhere.iter().map(|document| (document.id.as_str(), document.body.clone())).collect::<Vec<_>>(), [("i1", Some(custom_indicator("i1", 1)))]);
    assert!(get(&mut bob, "/v1/documents/custom_indicators").await.json::<Vec<StoredDocument>>().await.unwrap().is_empty());
    assert_eq!(error_code(get(&mut bob, path).await).await, (404, "document_not_found".to_owned()));

    let removed = written(second_browser.send(Method::DELETE, path, r#"{"readVersion":1}"#).await).await;
    assert!(removed.deleted);
    assert!(get(&mut first_browser, "/v1/documents/custom_indicators").await.json::<Vec<StoredDocument>>().await.unwrap().is_empty());
    let revived = written(put(&mut first_browser, path, removed.version, custom_indicator("i1", 2)).await).await;
    assert_eq!((revived.deleted, revived.body), (false, Some(custom_indicator("i1", 2))));
}

#[tokio::test]
async fn custom_indicators_refuse_bad_bodies_and_stop_at_the_size_and_count_limits() {
    use contract::documents::MAX_CUSTOM_INDICATORS;
    let harness = Harness::start().await;
    let mut alice = harness.login("google", "alice").await;
    let path = "/v1/documents/custom_indicators/i1";

    let mut other_id = custom_indicator("i1", 1);
    other_id["id"] = json!("i2");
    let mut blank_name = custom_indicator("i1", 1);
    blank_name["name"] = json!("  ");
    let mut long_source = custom_indicator("i1", 1);
    long_source["source"] = json!("x".repeat(32 * 1024 + 1));
    let mut bad_view = custom_indicator("i1", 1);
    bad_view["look"]["plots"][0]["view"] = json!("pie");
    let mut no_look = custom_indicator("i1", 1);
    no_look.as_object_mut().unwrap().remove("look");
    let mut long_description = custom_indicator("i1", 1);
    long_description["description"] = json!("가".repeat(81));
    let mut long_origin = custom_indicator("i1", 1);
    long_origin["originSource"] = json!("x".repeat(32 * 1024 + 1));
    for bad in [other_id, blank_name, long_source, long_description, long_origin, bad_view, no_look, json!("text")] {
        assert_eq!(error_code(put(&mut alice, path, 0, bad.clone()).await).await, (400, "invalid_request".to_owned()), "{bad}");
    }
    assert!(get(&mut alice, "/v1/documents/custom_indicators").await.json::<Vec<StoredDocument>>().await.unwrap().is_empty());

    let mut full_source = custom_indicator("i1", 1);
    full_source["source"] = json!("\"".repeat(32 * 1024));
    full_source["originSource"] = json!("\"".repeat(32 * 1024));
    full_source["description"] = json!("가".repeat(80));
    let saved = written(put(&mut alice, path, 0, full_source.clone()).await).await;
    assert_eq!(saved.body, Some(full_source));
    for index in 1..MAX_CUSTOM_INDICATORS {
        let id = format!("n{index}");
        written(put(&mut alice, &format!("/v1/documents/custom_indicators/{id}"), 0, custom_indicator(&id, 1)).await).await;
    }
    assert_eq!(error_code(put(&mut alice, "/v1/documents/custom_indicators/over", 0, custom_indicator("over", 1)).await).await.0, 400);
    written(put(&mut alice, path, 1, custom_indicator("i1", 2)).await).await;
    assert_eq!(conflict(put(&mut alice, path, 1, custom_indicator("i1", 3)).await).await.code, "version_conflict");
    written(alice.send(Method::DELETE, "/v1/documents/custom_indicators/n1", r#"{"readVersion":1}"#).await).await;
    written(put(&mut alice, "/v1/documents/custom_indicators/over", 0, custom_indicator("over", 1)).await).await;
}

fn journal_month(day: &str, memo: &str, revision: i64) -> Value {
    json!({
        "revision": revision,
        "entries": [{
            "accountRef": "acc_opaque_demo",
            "day": day,
            "orderNo": "0001001",
            "code": "005930",
            "memo": memo,
            "tags": ["돌파"],
            "chart": { "period": "5m", "indicators": ["vwap"] }
        }]
    })
}

#[tokio::test]
async fn journal_documents_validate_id_body_conflicts_deletes_events_and_account_erasure() {
    let harness = Harness::start().await;
    let mut writer = harness.login("google", "journal-user").await;
    let mut watcher = harness.login("google", "journal-user").await;
    let mut stream = get(&mut watcher, "/v1/document-events").await;
    assert_eq!(stream.status(), 200);

    let first_body = journal_month("2026-11-09", "오전장 돌파", 1);
    let first = written(put(&mut writer, "/v1/documents/journal/2026-11", 0, first_body.clone()).await).await;
    assert_eq!((first.kind, first.id.as_str(), first.version, first.body), (DocumentKind::Journal, "2026-11", 1, Some(first_body.clone())));

    let mut buffer = String::new();
    let pushed = next_change(&mut stream, &mut buffer).await;
    assert_eq!((pushed.kind, pushed.id.as_str(), pushed.version, pushed.deleted), (DocumentKind::Journal, "2026-11", 1, false));

    let fetched: StoredDocument = get(&mut writer, "/v1/documents/journal/2026-11").await.json().await.unwrap();
    assert_eq!(fetched.body, Some(first_body));

    let stale = conflict(put(&mut writer, "/v1/documents/journal/2026-11", 0, journal_month("2026-11-09", "충돌", 2)).await).await;
    assert_eq!(stale.code, "version_conflict");

    assert_eq!(error_code(put(&mut writer, "/v1/documents/journal/2026-13", 0, journal_month("2026-11-09", "잘못된 월", 1)).await).await, (400, "invalid_request".to_owned()));
    let mut forbidden = journal_month("2026-11-09", "금지 칸", 2);
    forbidden["entries"][0]["price"] = json!(70_000);
    assert_eq!(error_code(put(&mut writer, "/v1/documents/journal/2026-11", 1, forbidden).await).await, (400, "invalid_request".to_owned()));
    assert_eq!(error_code(put(&mut writer, "/v1/documents/journal/2026-11", 1, journal_month("2026-12-01", "월 불일치", 2)).await).await, (400, "invalid_request".to_owned()));

    let tombstone = written(writer.send(Method::DELETE, "/v1/documents/journal/2026-11", r#"{"readVersion":1}"#).await).await;
    assert_eq!((tombstone.version, tombstone.deleted, tombstone.body), (2, true, None));
    let revived = written(put(&mut writer, "/v1/documents/journal/2026-11", 2, journal_month("2026-11-10", "복원", 3)).await).await;
    assert_eq!(revived.version, 3);

    assert_eq!(writer.send(Method::DELETE, "/v1/account", "{}").await.status(), 204);
    let mut after_erase = harness.login("google", "journal-user").await;
    assert_eq!(error_code(get(&mut after_erase, "/v1/documents/journal/2026-11").await).await, (404, "document_not_found".to_owned()));
    let listed: Vec<StoredDocument> = get(&mut after_erase, "/v1/documents/journal").await.json().await.unwrap();
    assert!(listed.is_empty());
}

#[tokio::test]
async fn writing_for_one_account_delivers_only_to_that_accounts_streams() {
    let harness = Harness::start().await;
    let mut alice_writer = harness.login("google", "hub-alice").await;
    let mut alice_stream = get(&mut harness.login("google", "hub-alice").await, "/v1/document-events").await;
    let mut bob_stream = get(&mut harness.login("google", "hub-bob").await, "/v1/document-events").await;
    let mut carol_stream = get(&mut harness.login("google", "hub-carol").await, "/v1/document-events").await;
    assert_eq!((alice_stream.status().as_u16(), bob_stream.status().as_u16(), carol_stream.status().as_u16()), (200, 200, 200));

    let before = harness.store.change_deliveries();
    for seq in 1..=10 {
        written(put(&mut alice_writer, &format!("/v1/documents/layouts/doc-{seq}"), 0, json!({"seq": seq})).await).await;
    }
    let delivered = harness.store.change_deliveries() - before;
    assert_eq!(delivered, 10);

    let mut alice_buf = String::new();
    for seq in 1..=10 {
        assert_eq!(next_change(&mut alice_stream, &mut alice_buf).await.seq, seq);
    }
    let _ = (&mut bob_stream, &mut carol_stream);
}

#[tokio::test]
async fn a_write_reaches_both_connections_of_the_same_account_without_waking_another_account() {
    let harness = Harness::start().await;
    let mut alice_a = harness.login("google", "two-conn-alice").await;
    let mut alice_b = harness.login("google", "two-conn-alice").await;
    let mut bob = harness.login("naver", "two-conn-bob").await;

    let mut stream_a = get(&mut alice_a, "/v1/document-events").await;
    let mut stream_b = get(&mut alice_b, "/v1/document-events").await;
    let mut stream_bob = get(&mut bob, "/v1/document-events").await;
    assert_eq!((stream_a.status().as_u16(), stream_b.status().as_u16(), stream_bob.status().as_u16()), (200, 200, 200));

    let before = harness.store.change_deliveries();
    for seq in 1..=5 {
        written(put(&mut alice_a, &format!("/v1/documents/layouts/item-{seq}"), 0, json!({"n": seq})).await).await;
    }
    assert_eq!(harness.store.change_deliveries() - before, 10);

    let (mut buf_a, mut buf_b) = (String::new(), String::new());
    for seq in 1..=5 {
        assert_eq!(next_change(&mut stream_a, &mut buf_a).await.seq, seq);
        assert_eq!(next_change(&mut stream_b, &mut buf_b).await.seq, seq);
    }

    written(put(&mut bob, "/v1/documents/settings/main", 0, json!({"owner": "bob"})).await).await;
    let mut buf_bob = String::new();
    let bob_first = next_change(&mut stream_bob, &mut buf_bob).await;
    assert_eq!((bob_first.kind, bob_first.id.as_str(), bob_first.seq), (DocumentKind::Settings, "main", 1));
}

#[tokio::test]
async fn closing_all_event_streams_clears_subscribed_accounts() {
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let harness = Harness::start_with(common::Options { shutdown: Some(shutdown), ..common::Options::default() }).await;
    let mut alice = harness.login("google", "close-alice").await;
    let mut bob = harness.login("naver", "close-bob").await;
    let mut stream_alice = get(&mut alice, "/v1/document-events").await;
    let mut stream_bob = get(&mut bob, "/v1/document-events").await;
    assert_eq!((stream_alice.status().as_u16(), stream_bob.status().as_u16()), (200, 200));
    assert_eq!(harness.store.subscribed_accounts(), 2);

    stop.send(true).unwrap();
    while let Ok(Some(_)) = tokio::time::timeout(Duration::from_secs(5), stream_alice.chunk()).await.expect("앨리스 스트림 종료") {}
    while let Ok(Some(_)) = tokio::time::timeout(Duration::from_secs(5), stream_bob.chunk()).await.expect("밥 스트림 종료") {}
    drop(stream_alice);
    drop(stream_bob);
    assert_eq!(harness.store.subscribed_accounts(), 0);
}

#[tokio::test]
async fn a_lagging_stream_catches_up_without_missing_any_sequence() {
    let harness = Harness::start().await;
    let mut writer = harness.login("google", "lag-writer").await;
    let mut watcher = harness.login("google", "lag-writer").await;
    let mut stream = get(&mut watcher, "/v1/document-events").await;
    assert_eq!(stream.status(), 200);

    let total = api::store::ACCOUNT_CHANGE_CAPACITY as i64 + 10;
    for seq in 1..=total {
        written(put(&mut writer, &format!("/v1/documents/layouts/lag-{seq}"), 0, json!({"n": seq})).await).await;
    }

    let mut buffer = String::new();
    for seq in 1..=total {
        assert_eq!(next_change(&mut stream, &mut buffer).await.seq, seq);
    }
}

#[tokio::test]
async fn change_feed_and_put_mutations_do_not_read_existing_bodies() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "skip-body").await;
    for index in 0..10 {
        written(put(&mut browser, &format!("/v1/documents/layouts/doc-{index}"), 0, json!({"n": index})).await).await;
    }

    let before_writes = harness.store.document_body_reads();
    for version in 1..=5 {
        written(put(&mut browser, "/v1/documents/layouts/doc-0", version, json!({"n": version * 10})).await).await;
    }
    assert_eq!(browser.send(Method::DELETE, "/v1/documents/layouts/doc-1", r#"{"readVersion":1}"#).await.status(), 200);
    let writes_body_reads = harness.store.document_body_reads() - before_writes;

    let before_feed = harness.store.document_body_reads();
    let feed = changes(&mut browser, "").await;
    assert_eq!(feed.changes.len(), 10);
    let feed_body_reads = harness.store.document_body_reads() - before_feed;

    assert_eq!((writes_body_reads, feed_body_reads), (0, 0));

    let before_conflict = harness.store.document_body_reads();
    let stale = conflict(put(&mut browser, "/v1/documents/layouts/doc-0", 1, json!({"n": 999})).await).await;
    assert_eq!(stale.latest.as_ref().and_then(|latest| latest.body.as_ref()), Some(&json!({"n": 50})));
    assert_eq!(harness.store.document_body_reads() - before_conflict, 1);

    let patch_path = "/v1/documents/drawings/005930";
    let before_first_patch = harness.store.document_body_reads();
    written(browser.send(Method::PATCH, patch_path, &json!({"ops": [{"op": "put", "itemId": "a", "item": {"x": 1}}]}).to_string()).await).await;
    assert_eq!(harness.store.document_body_reads() - before_first_patch, 0);

    let before_merge_patch = harness.store.document_body_reads();
    let merged = written(browser.send(Method::PATCH, patch_path, &json!({"ops": [{"op": "put", "itemId": "b", "item": {"x": 2}}]}).to_string()).await).await;
    assert_eq!(merged.body, Some(json!({"items": {"a": {"x": 1}, "b": {"x": 2}}})));
    assert_eq!(harness.store.document_body_reads() - before_merge_patch, 1);
}

#[tokio::test]
async fn legacy_watchlist_merge_is_rejected_through_the_store() {
    let harness = Harness::start().await;
    let mut browser = harness.login("google", "watch-merge").await;
    let path = "/v1/documents/watchlists/main";
    let two = json!({"lists": [{"id": "a"}, {"id": "b"}], "version": 3});
    written(put(&mut browser, path, 0, two.clone()).await).await;

    let (status, _) = error_code(put(&mut browser, path, 1, json!({"lists": [{"id": "a"}]})).await).await;
    assert_eq!(status, 400);
    let stored: StoredDocument = get(&mut browser, path).await.json().await.unwrap();
    assert_eq!((stored.version, stored.body), (1, Some(two)));

    let before_versioned = harness.store.document_body_reads();
    let one = json!({"lists": [{"id": "a"}], "version": 3});
    let updated = written(put(&mut browser, path, 1, one.clone()).await).await;
    assert_eq!((updated.version, updated.body), (2, Some(one)));
    assert_eq!(harness.store.document_body_reads() - before_versioned, 0);
}
