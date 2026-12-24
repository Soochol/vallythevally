use crate::common;

use api::documents::Mutation;
use api::store::{CatalogPublisher, IdentityEntry, KeyOwnerRequest, NewOrderIntent, OrderSendStartOutcome, Store, TermsVersion};
use contract::SymbolCode;
use contract::audit::{AuditEvent, AuditHash, OrderAuditOrigin};
use contract::device::DeviceKeyFingerprint;
use contract::documents::DocumentKind;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue};
use contract::heatmap_catalog::{CatalogTheme, CatalogThemeChange, HeatmapCatalog, HeatmapCatalogChanges};
use contract::key_owner::{KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace};
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use contract::vault_blob::{VaultBlob, VaultKdf};
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqlitePool};
use std::borrow::Cow;
use std::time::Duration;

async fn account(store: &Store, subject: &str) -> AccountId {
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, subject, 1, 10, &terms).await.unwrap() else { panic!("새 계정이어야 한다") };
    account
}

async fn outside(path: &std::path::Path) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(path).foreign_keys(true)).await.unwrap()
}

fn place_order() -> OrderCommand {
    OrderCommand::Place { target: BrokerAccountRef { broker: contract::Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: contract::gateway::OrderFunding::Cash }
}

fn themes(id: &str) -> Vec<CatalogTheme> {
    vec![CatalogTheme { id: id.to_owned(), name: "테마".to_owned(), symbols: vec![SymbolCode::parse("005930").unwrap()] }]
}

async fn rows_of(pool: &SqlitePool, account: AccountId) -> Vec<(String, i64)> {
    let tables: Vec<String> = sqlx::query_scalar("SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name = 'account_id')").fetch_all(pool).await.unwrap();
    let mut counts = Vec::new();
    for table in tables {
        let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM \"{table}\" WHERE account_id = $1"))).bind(account.as_bytes().as_slice()).fetch_one(pool).await.unwrap();
        counts.push((table, count));
    }
    counts
}

#[tokio::test]
async fn deleting_an_account_cascades_through_the_append_only_triggers() {
    let store = common::sqlite_store().await;
    let account = account(&store, "leaving").await;
    store.insert_session("session-token", account, LoginProvider::Google, 1).await.unwrap();
    let pool = outside(&store.database.sqlite_path().unwrap()).await;
    sqlx::query("INSERT INTO account_cells (account_id, cell) VALUES ($1, 0)").bind(account.as_bytes().as_slice()).execute(&pool).await.unwrap();
    store.mutate_document(account, DocumentKind::Layouts, "main", Mutation::Put { read_version: 0, body: serde_json::json!({}) }, 1).await.unwrap();
    store.append_audit(account, 2, None, AuditEvent::Login { provider: LoginProvider::Google }).await.unwrap();
    store.record_order_intent(account, None, NewOrderIntent { key: IdempotencyKey::parse("leaving-order-00000001").unwrap(), command: place_order(), origin: OrderAuditOrigin::Web, confirm_high_value: false }, 3).await.unwrap();
    store.record_attendance(account, domain::KstDate::new(2026, 12, 28).unwrap()).await.unwrap();
    store.publish_heatmap_catalog(0, themes("t-1"), None, Vec::new(), CatalogPublisher::Session { account, device_key: None }, 4).await.unwrap();

    let before = rows_of(&pool, account).await;
    for table in ["identities", "sessions", "account_cells", "documents", "audit_log", "order_intents", "account_attendance_days"] {
        assert!(before.iter().any(|(name, count)| name == table && *count > 0), "{table}: {before:?}");
    }

    store.delete_account(account).await.unwrap();
    assert!(rows_of(&pool, account).await.iter().all(|(_, count)| *count == 0));
    let publisher: (i64, Option<Vec<u8>>) = sqlx::query_as("SELECT version, published_by FROM heatmap_catalog_versions").fetch_one(&pool).await.unwrap();
    assert_eq!(publisher, (1, None));
}

#[tokio::test]
async fn the_database_file_refuses_to_rewrite_audit_rows_and_catalog_history() {
    let store = common::sqlite_store().await;
    let account = account(&store, "immutable").await;
    store.append_audit(account, 2, None, AuditEvent::Login { provider: LoginProvider::Google }).await.unwrap();
    store.publish_heatmap_catalog(0, themes("t-1"), Some("n".to_owned()), Vec::new(), CatalogPublisher::Session { account, device_key: None }, 4).await.unwrap();
    let pool = outside(&store.database.sqlite_path().unwrap()).await;
    for statement in [
        "UPDATE audit_log SET entry = '{}'",
        "DELETE FROM audit_log",
        "UPDATE heatmap_catalog_versions SET body = 'x'",
        "UPDATE heatmap_catalog_versions SET note = 'x'",
        "UPDATE heatmap_catalog_versions SET reasons = 'x'",
        "UPDATE heatmap_catalog_versions SET published_by = NULL",
        "DELETE FROM heatmap_catalog_versions",
    ] {
        let refused = sqlx::query(statement).execute(&pool).await.unwrap_err().to_string();
        assert!(refused.contains("덧붙이기만") || refused.contains("지우지 않는다"), "{statement}: {refused}");
    }
}

#[tokio::test]
async fn corrupt_sqlite_rows_surface_as_errors_instead_of_disappearing() {
    let store = common::sqlite_store().await;
    let account = account(&store, "corrupt").await;
    let pool = outside(&store.database.sqlite_path().unwrap()).await;
    let id = account.as_bytes().as_slice();
    sqlx::query("INSERT INTO device_keys (account_id, fingerprint, public_key, registered_at_ms) VALUES ($1, $2, $3, 0)").bind(id).bind([9u8; 32].as_slice()).bind([1u8; 3].as_slice()).execute(&pool).await.unwrap();
    assert!(store.device_key(account, DeviceKeyFingerprint::from_bytes([9; 32])).await.is_err());

    let body = serde_json::to_string(&themes("t-2")).unwrap();
    sqlx::query("INSERT INTO heatmap_catalog (singleton, version, body, size, updated_at_ms) VALUES (1, 2, $1, $2, 100)")
        .bind(&body)
        .bind(i64::try_from(body.len()).unwrap())
        .execute(&pool)
        .await
        .unwrap();
    let missing = store.heatmap_catalog_changes(1).await.unwrap_err().to_string();
    assert!(missing.contains("heatmap_catalog_versions.version"), "{missing}");
}

#[tokio::test]
async fn a_send_start_mark_waits_for_the_write_lock_and_sees_a_close_made_under_it() {
    let store = common::sqlite_store().await;
    let account = account(&store, "send-lock").await;
    let key = IdempotencyKey::parse("send-lock-order-000001").unwrap();
    store.record_order_intent(account, None, NewOrderIntent { key: key.clone(), command: place_order(), origin: OrderAuditOrigin::Web, confirm_high_value: false }, 20).await.unwrap();
    let pool = outside(&store.database.sqlite_path().unwrap()).await;
    let mut closing = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    sqlx::query("UPDATE order_intents SET result = '{\"result\":\"duplicate\"}', settled_at_ms = 25 WHERE account_id = $1").bind(account.as_bytes().as_slice()).execute(&mut *closing).await.unwrap();
    let mut marking = tokio::spawn({
        let (store, key) = ((*store).clone(), key.clone());
        async move { store.mark_order_send_started(account, &key, 30).await.unwrap() }
    });
    assert!(tokio::time::timeout(Duration::from_millis(300), &mut marking).await.is_err(), "표시는 쓰기 잠금을 기다린다");
    closing.commit().await.unwrap();
    assert_eq!(marking.await.unwrap(), OrderSendStartOutcome::Closed);
    let marked: Option<i64> = sqlx::query_scalar("SELECT send_started_at_ms FROM order_intents WHERE account_id = $1").bind(account.as_bytes().as_slice()).fetch_one(&pool).await.unwrap();
    assert_eq!(marked, None);
}

#[tokio::test]
async fn a_failed_history_insert_rolls_back_the_whole_catalog_publish_in_the_file() {
    let store = common::sqlite_store().await;
    store.publish_heatmap_catalog(0, themes("t-1"), None, Vec::new(), CatalogPublisher::Cli, 4).await.unwrap();
    let current = store.heatmap_catalog().await.unwrap();
    let pool = outside(&store.database.sqlite_path().unwrap()).await;
    sqlx::query("CREATE TRIGGER fail_catalog_version_insert BEFORE INSERT ON heatmap_catalog_versions BEGIN SELECT RAISE(ABORT, 'forced_version_failure'); END").execute(&pool).await.unwrap();
    assert!(store.publish_heatmap_catalog(1, themes("t-fail"), None, Vec::new(), CatalogPublisher::Cli, 999).await.is_err());
    sqlx::query("DROP TRIGGER fail_catalog_version_insert").execute(&pool).await.unwrap();
    assert_eq!(store.heatmap_catalog().await.unwrap(), current);
    assert_eq!(store.heatmap_catalog_versions().await.unwrap().len(), 1);
}

#[tokio::test]
async fn the_file_is_private_keeps_its_rows_across_a_reopen_and_knows_every_document_kind() {
    let folder = tempfile::Builder::new().prefix("api-store-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("state").join("api.db");
    let first = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();
    let account = account(&first, "durable").await;
    drop(first);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &std::path::Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(path.parent().unwrap()), mode(&path)), (0o700, 0o600));
    }
    let again = Store::sqlite(&path, api::store::GroupCommit::Off).await.unwrap();
    assert_eq!(again.account_created_at(account).await.unwrap(), Some(1));
    let pool = outside(&path).await;
    let mut kinds: Vec<String> = sqlx::query_scalar("SELECT kind FROM document_kinds").fetch_all(&pool).await.unwrap();
    kinds.sort();
    let mut expected: Vec<String> = DocumentKind::ALL.iter().map(|kind| kind.wire_name().to_owned()).collect();
    expected.sort();
    assert_eq!(kinds, expected);
    let journal: String = sqlx::query_scalar("PRAGMA journal_mode").fetch_one(&pool).await.unwrap();
    assert_eq!(journal, "wal");
}

async fn count(pool: &SqlitePool, table: &str, account: AccountId) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table} WHERE account_id = $1"))).bind(account.as_bytes().as_slice()).fetch_one(pool).await.unwrap()
}

async fn pile_up(pool: &SqlitePool, account: AccountId, audit_rows: i64, documents: i64) {
    sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < $2) INSERT INTO audit_log (account_id, seq, prev_hash, hash, entry, at_ms, event_type) SELECT $1, i, zeroblob(32), zeroblob(32), '{}', i, 'login' FROM n")
        .bind(account.as_bytes().as_slice())
        .bind(audit_rows)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < $2) INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) SELECT $1, 'layouts', 'd' || i, 1, 0, '{}', 2, i, 0 FROM n")
        .bind(account.as_bytes().as_slice())
        .bind(documents)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn a_large_account_is_deleted_in_steps_and_leaves_its_neighbour_alone() {
    let store = common::sqlite_store().await;
    let leaving = account(&store, "large").await;
    let staying = account(&store, "neighbour").await;
    let pool = outside(&store.database.sqlite_path().unwrap()).await;
    pile_up(&pool, leaving, 4_500, 1_200).await;
    pile_up(&pool, staying, 3, 2).await;
    let before = store.storage_stats().unwrap().batches;
    store.delete_account(leaving).await.unwrap();
    assert!(store.storage_stats().unwrap().batches - before > 3);
    assert!(rows_of(&pool, leaving).await.iter().all(|(_, count)| *count == 0));
    assert_eq!((count(&pool, "audit_log", staying).await, count(&pool, "documents", staying).await), (3, 2));
    assert_eq!(store.account_count().await.unwrap(), 1);
}

#[tokio::test]
async fn an_interrupted_deletion_has_already_withdrawn_access_and_is_finished_later() {
    for resume_by_reopening in [false, true] {
        let store = common::sqlite_store().await;
        let path = store.database.sqlite_path().unwrap();
        let leaving = account(&store, "interrupted").await;
        store.insert_session("session-token", leaving, LoginProvider::Google, 1).await.unwrap();
        let pool = outside(&path).await;
        pile_up(&pool, leaving, 2_500, 1).await;
        sqlx::query("CREATE TRIGGER interrupt_closure BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'forced_interruption'); END").execute(&pool).await.unwrap();
        assert!(store.delete_account(leaving).await.is_err());
        assert!(store.touch_session("session-token", 2).await.unwrap().is_none());
        assert_eq!((count(&pool, "identities", leaving).await, count(&pool, "account_closures", leaving).await), (0, 1));
        assert_eq!(count(&pool, "audit_log", leaving).await, 500);
        sqlx::query("DROP TRIGGER interrupt_closure").execute(&pool).await.unwrap();
        let reopened;
        if resume_by_reopening {
            reopened = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();
        } else {
            store.purge_expired(10).await.unwrap();
            reopened = (*store).clone();
        }
        assert!(rows_of(&pool, leaving).await.iter().all(|(_, count)| *count == 0));
        assert_eq!(reopened.account_count().await.unwrap(), 0);
    }
}

#[tokio::test]
async fn writes_for_an_account_mid_closure_are_refused_and_leave_no_rows() {
    let store = common::sqlite_store().await;
    let path = store.database.sqlite_path().unwrap();
    let leaving = account(&store, "closing-writes").await;
    let pool = outside(&path).await;
    pile_up(&pool, leaving, 2_500, 1).await;
    sqlx::query("CREATE TRIGGER pause_closure BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'paused'); END").execute(&pool).await.unwrap();
    assert!(store.delete_account(leaving).await.is_err());
    assert_eq!(count(&pool, "account_closures", leaving).await, 1);

    let key_claim = KeyOwnerRequest {
        account: leaving,
        broker: contract::Broker::Kiwoom,
        key_fingerprint: KeyOwnerFingerprint::parse(&"a".repeat(64)).unwrap(),
        place: KeyOwnerPlace::Gateway,
        holder: KeyOwnerHolder::parse(&"b".repeat(32)).unwrap(),
        takeover: false,
        device_key: None,
    };
    assert!(store.claim_key_owner(key_claim, 100).await.is_err());
    let intent = NewOrderIntent { key: IdempotencyKey::parse("closing-order-00000001").unwrap(), command: place_order(), origin: OrderAuditOrigin::Web, confirm_high_value: false };
    assert!(store.record_order_intent(leaving, None, intent, 101).await.is_err());
    assert!(!matches!(
        store.mutate_document(leaving, DocumentKind::Layouts, "during-close", Mutation::Put { read_version: 0, body: serde_json::json!({}) }, 102).await,
        Ok(api::store::DocumentOutcome::Written(_))
    ));
    let blob = VaultBlob {
        format: 1,
        version: 1,
        kdf: VaultKdf::Argon2id { memory_kib: 65_536, iterations: 3, parallelism: 1 },
        salt: "AAAAAAAAAAAAAAAAAAAAAA".to_owned(),
        iv: "AAAAAAAAAAAAAAAA".to_owned(),
        ciphertext: "AAAA".to_owned(),
    };
    assert_eq!(store.put_vault_blob(leaving, 0, blob.clone(), 103).await.unwrap(), api::store::VaultBlobWrite::AccountNotFound);
    assert_eq!(store.put_vault_blob(leaving, 1, VaultBlob { version: 2, ..blob }, 103).await.unwrap(), api::store::VaultBlobWrite::AccountNotFound);
    assert_eq!(store.delete_vault_blob(leaving, 1).await.unwrap(), api::store::VaultBlobWrite::AccountNotFound);
    assert!(store.update_profile(leaving, api::store::ProfileUpdate { nickname: api::store::FieldUpdate::Set("nope".to_owned()), email: api::store::FieldUpdate::Keep }).await.is_err());
    assert!(store.append_audit(leaving, 104, None, AuditEvent::Login { provider: LoginProvider::Google }).await.is_err());
    store.record_attendance(leaving, domain::KstDate::new(2026, 12, 28).unwrap()).await.unwrap();
    let direct_attendance = sqlx::query("INSERT INTO account_attendance_days (account_id, day) VALUES ($1, $2)")
        .bind(leaving.as_bytes().as_slice())
        .bind(domain::KstDate::new(2026, 12, 28).unwrap().days_since_epoch())
        .execute(&pool)
        .await
        .unwrap_err()
        .to_string();
    assert!(direct_attendance.contains("account_closing"), "{direct_attendance}");

    assert_eq!(count(&pool, "key_owners", leaving).await, 0);
    assert_eq!(count(&pool, "order_intents", leaving).await, 0);
    assert_eq!(count(&pool, "vault_blobs", leaving).await, 0);
    assert_eq!(count(&pool, "account_attendance_days", leaving).await, 0);
    assert_eq!(count(&pool, "documents", leaving).await, 1);
    assert_eq!(count(&pool, "audit_log", leaving).await, 500);

    sqlx::query("DROP TRIGGER pause_closure").execute(&pool).await.unwrap();
    store.purge_expired(200).await.unwrap();
    assert!(rows_of(&pool, leaving).await.iter().all(|(_, n)| *n == 0));
}

#[tokio::test]
async fn audit_page_and_document_changes_read_consistent_snapshots_under_concurrent_writes() {
    let store = common::sqlite_store().await;
    let owner = account(&store, "snapshot-reader").await;
    let writer_store = (*store).clone();
    let writer = tokio::spawn(async move {
        for index in 0..200_i64 {
            writer_store.append_audit(owner, 1_000 + index, None, AuditEvent::OrderSwitch { enabled: index % 2 == 0 }).await.unwrap();
            let id = format!("doc-{index}");
            writer_store.mutate_document(owner, DocumentKind::Layouts, &id, Mutation::Put { read_version: 0, body: serde_json::json!({"n": index}) }, 1_000 + index).await.unwrap();
        }
    });
    while !writer.is_finished() {
        let audit = store.audit_page(owner, 0, 500).await.unwrap();
        assert!(!audit.more);
        assert_eq!(audit.cursor, audit.head_seq, "찢어진 감사 스냅샷: cursor={} head={}", audit.cursor, audit.head_seq);
        let tail_hash = audit.records.last().map_or(AuditHash::GENESIS, |record| record.hash);
        assert_eq!(tail_hash, audit.head_hash, "찢어진 감사 해시: cursor={} head={}", audit.cursor, audit.head_seq);
        let changes = store.changes(owner, 0, 500).await.unwrap();
        assert!(!changes.more && !changes.resync);
        assert_eq!(changes.cursor, changes.head, "찢어진 문서 스냅샷: cursor={} head={}", changes.cursor, changes.head);
    }
    writer.await.unwrap();
}

#[tokio::test]
async fn migrating_existing_catalog_history_to_0012_preserves_rows_triggers_and_diff() {
    let folder = tempfile::Builder::new().prefix("api-migrate-0012-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let mut legacy = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true)).await.unwrap();
    let mut pre_0012 = sqlx::migrate!("./migrations-sqlite");
    pre_0012.migrations = Cow::Owned(pre_0012.migrations.iter().filter(|migration| migration.version <= 11).cloned().collect());
    pre_0012.run(&mut legacy).await.unwrap();

    let publisher = AccountId::from_bytes([7u8; 16]);
    sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key) VALUES ($1, 'google', 1, $2)")
        .bind(publisher.as_bytes().as_slice())
        .bind([3u8; 32].as_slice())
        .execute(&mut legacy)
        .await
        .unwrap();

    let v1_themes = vec![
        CatalogTheme { id: "t-1".to_owned(), name: "반도체".to_owned(), symbols: vec![SymbolCode::parse("005930").unwrap(), SymbolCode::parse("000660").unwrap()] },
        CatalogTheme { id: "t-2".to_owned(), name: "로봇".to_owned(), symbols: vec![SymbolCode::parse("277810").unwrap()] },
    ];
    let v2_themes = vec![
        CatalogTheme { id: "t-1".to_owned(), name: "반도체".to_owned(), symbols: vec![SymbolCode::parse("005930").unwrap(), SymbolCode::parse("042700").unwrap()] },
        CatalogTheme { id: "t-3".to_owned(), name: "전력".to_owned(), symbols: vec![SymbolCode::parse("267260").unwrap()] },
    ];
    let v1_body = serde_json::to_string(&v1_themes).unwrap();
    let v2_body = serde_json::to_string(&v2_themes).unwrap();
    sqlx::query("INSERT INTO heatmap_catalog (singleton, version, body, size, updated_at_ms, updated_by) VALUES (1, 2, $1, $2, 2000, $3)")
        .bind(&v2_body)
        .bind(i64::try_from(v2_body.len()).unwrap())
        .bind(publisher.as_bytes().as_slice())
        .execute(&mut legacy)
        .await
        .unwrap();
    sqlx::query("INSERT INTO heatmap_catalog_versions (version, body, published_at_ms, published_by, via, note, added, removed, changed) VALUES (1, $1, 1000, $2, 'session', 'v1', 2, 0, 0)")
        .bind(&v1_body)
        .bind(publisher.as_bytes().as_slice())
        .execute(&mut legacy)
        .await
        .unwrap();
    sqlx::query("INSERT INTO heatmap_catalog_versions (version, body, published_at_ms, published_by, via, note, added, removed, changed) VALUES (2, $1, 2000, $2, 'session', 'v2', 1, 1, 1)")
        .bind(&v2_body)
        .bind(publisher.as_bytes().as_slice())
        .execute(&mut legacy)
        .await
        .unwrap();
    legacy.close().await.unwrap();

    let store = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();
    assert_eq!(store.heatmap_catalog().await.unwrap(), HeatmapCatalog { version: 2, updated_at_ms: 2000, themes: v2_themes.clone() });

    let versions = store.heatmap_catalog_versions().await.unwrap();
    assert_eq!(versions.len(), 2);
    assert_eq!((versions[0].version, versions[0].published_by, &versions[0].reasons), (1, Some(publisher), &Vec::new()));
    assert_eq!((versions[1].version, versions[1].published_by, &versions[1].reasons), (2, Some(publisher), &Vec::new()));

    assert_eq!(
        store.heatmap_catalog_changes(1).await.unwrap(),
        HeatmapCatalogChanges {
            since: 1,
            version: 2,
            updated_at_ms: 2000,
            added_themes: vec![v2_themes[1].clone()],
            removed_themes: vec![v1_themes[1].clone()],
            changed_themes: vec![CatalogThemeChange {
                name: "반도체".to_owned(),
                added: vec![SymbolCode::parse("042700").unwrap()],
                removed: vec![SymbolCode::parse("000660").unwrap()],
            }],
            reasons: Vec::new(),
        }
    );

    let pool = outside(&path).await;
    for statement in [
        "UPDATE heatmap_catalog_versions SET body = 'x'",
        "UPDATE heatmap_catalog_versions SET reasons = 'x'",
        "DELETE FROM heatmap_catalog_versions",
    ] {
        let refused = sqlx::query(statement).execute(&pool).await.unwrap_err().to_string();
        assert!(refused.contains("덧붙이기만"), "{statement}: {refused}");
    }

    store.delete_account(publisher).await.unwrap();
    assert_eq!(store.heatmap_catalog().await.unwrap(), HeatmapCatalog { version: 2, updated_at_ms: 2000, themes: v2_themes });
    let versions_after = store.heatmap_catalog_versions().await.unwrap();
    assert_eq!(versions_after.len(), 2);
    assert!(versions_after.iter().all(|row| row.published_by.is_none()));
}
