mod common;

use api::config::CellPlan;
use api::documents::Mutation;
use api::store::{AccountSlot, AccumulateClaim, CatalogPublisher, CheckError, ClaimOrigin, MigrateError, NewOrderIntent, OrderIntentOutcome, SignupGate, SignupSettings, Store, StoredLease, TermsVersion, migrate_postgres, verify_copy, verify_database};
use common::{GROUP_COMMIT, TestStore};
use contract::SymbolCode;
use contract::accumulate::{AccumulatePlan, AccumulateRuleId, AccumulateRunRecord, AccumulateRunReply, AccumulateSkip};
use contract::audit::{AuditEvent, OrderAuditOrigin};
use contract::device::DeviceKeyFingerprint;
use contract::documents::DocumentKind;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue};
use contract::heatmap_catalog::CatalogTheme;
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use contract::vault_blob::{VaultBlob, VaultKdf};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use sqlx::{PgPool, Row};
use std::path::{Path, PathBuf};

const SESSION: &str = "migrated-session-token";
const RUN_DATE: &str = "20270118";

struct Source {
    store: TestStore,
    url: String,
    pool: PgPool,
    account: AccountId,
}

fn place_order(broker_account: &str) -> OrderCommand {
    OrderCommand::Place { target: BrokerAccountRef { broker: contract::Broker::Kiwoom, broker_account: BrokerAccountNo::parse(broker_account).unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 }
}

fn themes(id: &str) -> Vec<CatalogTheme> {
    vec![CatalogTheme { id: id.to_owned(), name: "반도체".to_owned(), symbols: vec![SymbolCode::parse("005930").unwrap()] }]
}

fn order(key: &str, broker_account: &str) -> NewOrderIntent {
    NewOrderIntent { key: IdempotencyKey::parse(key).unwrap(), command: place_order(broker_account), origin: OrderAuditOrigin::Web }
}

async fn account(store: &Store, subject: &str) -> AccountId {
    let AccountSlot::Created(account) = store.account_for_identity(LoginProvider::Google, subject, 1, 10).await.unwrap() else { panic!("새 계정이어야 한다") };
    account
}

async fn seeded() -> Option<Source> {
    let store = common::fresh_store().await;
    let Some(url) = store.database.postgres_url().map(str::to_owned) else {
        eprintln!("TIKK_API_TEST_DATABASE_URL이 없어 Postgres 이전 시험을 건너뛴다");
        return None;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    let account_id = account(&store, "moving").await;
    let other = account(&store, "bystander").await;
    store.insert_session(SESSION, account_id, 100).await.unwrap();
    store.assign_cell(account_id, CellPlan::new(2, 250).unwrap()).await.unwrap();
    for (id, body) in [("main", serde_json::json!({"name": "한글 레이아웃", "nested": {"list": [1, 2.5, null, true]}})), ("gone", serde_json::json!({}))] {
        store.mutate_document(account_id, DocumentKind::Layouts, id, Mutation::Put { read_version: 0, body }, 110).await.unwrap();
    }
    store.mutate_document(account_id, DocumentKind::Layouts, "gone", Mutation::Delete { read_version: 1 }, 111).await.unwrap();
    store.append_audit(account_id, 120, Some(DeviceKeyFingerprint::from_bytes([3; 32])), AuditEvent::Login { provider: LoginProvider::Google }).await.unwrap();
    store.append_audit(other, 121, None, AuditEvent::Login { provider: LoginProvider::Google }).await.unwrap();
    for (key, broker_account) in [("migrate-open-order-0001", "12345678"), ("migrate-sent-order-0001", "87654321")] {
        assert_eq!(store.record_order_intent(account_id, None, order(key, broker_account), 130).await.unwrap(), OrderIntentOutcome::Recorded);
    }
    store.mark_order_send_started(account_id, &IdempotencyKey::parse("migrate-sent-order-0001").unwrap(), 132).await.unwrap();
    store.put_lease(account_id, StoredLease { device_key: DeviceKeyFingerprint::from_bytes([3; 32]), envelope: "envelope".to_owned(), expires_at_ms: 900, granted_at_ms: 140 }).await.unwrap();
    let rule = AccumulateRuleId::parse("rule-0001").unwrap();
    store.record_accumulate_run(account_id, AccumulateRunRecord { rule_id: rule, run_date: RUN_DATE.to_owned(), at_ms: 150, reply: AccumulateRunReply::Skipped { reason: AccumulateSkip::NoLease } }).await.unwrap();
    store.claim_accumulate_run(account_id, "rule-0001", RUN_DATE, AccumulateClaim { plan: AccumulatePlan { quantity: 2, price: OrderPrice::Limit { price: 71_000 }, reference_price_won: 71_000, venue: OrderVenue::Krx }, origin: ClaimOrigin::App }, None, 151).await.unwrap();
    let blob = VaultBlob { format: 1, version: 1, kdf: VaultKdf::Argon2id { memory_kib: 65_536, iterations: 3, parallelism: 1 }, salt: "AAAAAAAAAAAAAAAAAAAAAA".into(), iv: "AAAAAAAAAAAAAAAA".into(), ciphertext: "eA".into() };
    store.put_vault_blob(account_id, 0, blob, 160).await.unwrap();
    store.publish_heatmap_catalog(0, themes("t-1"), None, CatalogPublisher::Cli, 170).await.unwrap();
    store.publish_heatmap_catalog(1, themes("t-2"), Some("둘째".to_owned()), CatalogPublisher::Session { account: account_id, device_key: None }, 171).await.unwrap();
    store.set_signup_settings(SignupSettings { gate: SignupGate::Paused, max_accounts: Some(500) }, 180).await.unwrap();
    store.record_terms_acceptance(account_id, &TermsVersion::parse("2027-01-01").unwrap(), 181).await.unwrap();
    let owner = account_id.as_bytes().as_slice();
    sqlx::query("INSERT INTO pending_logins (idp_state, provider, browser_hash, nonce, idp_code_verifier, expires_at) VALUES ('state', 'google', $1, 'nonce', 'verifier', 999)").bind([5u8; 32].as_slice()).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO device_keys (account_id, fingerprint, public_key, registered_at_ms) VALUES ($1, $2, $3, 190)").bind(owner).bind([3u8; 32].as_slice()).bind([4u8; 65].as_slice()).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO key_owners (broker, key_fingerprint, account_id, place, holder, device_fingerprint, claimed_at_ms, beat_at_ms) SELECT 1, repeat('a', 64), $1, 'web', repeat('b', 32), NULL, 200, 201").bind(owner).execute(&pool).await.unwrap();
    let quota = [7u8; 32];
    sqlx::query("INSERT INTO ai_usage_days (quota_key, day, calls, input_tokens, held_calls, held_tokens, held_micros, last_reserved_at_ms) VALUES ($1, DATE '2027-01-18', 3, 11, 1, 12, 13, 210)").bind(quota.as_slice()).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO ai_budget_days (day, calls, cost_micros, held_micros) VALUES (DATE '2027-01-18', 3, 14, 13)").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO ai_reservations (quota_key, day, held_tokens, held_micros, created_at_ms, expires_at_ms) VALUES ($1, DATE '2027-01-18', 12, 13, 210, 999)").bind(quota.as_slice()).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO ai_limits (quota_key, tier, day_calls, updated_at_ms) VALUES ($1, 'plus', 40, 220)").bind(quota.as_slice()).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO ai_events (at_ms, day, quota_key, model, attempt, outcome, upstream_status, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_micros, latency_ms) VALUES (230, DATE '2027-01-18', $1, 'synthetic-model', 2, 'compiled', 200, 1, 2, 3, 4, 5, 15)").bind(quota.as_slice()).execute(&pool).await.unwrap();
    Some(Source { store, url, pool, account: account_id })
}

fn workspace() -> (tempfile::TempDir, PathBuf) {
    let folder = tempfile::Builder::new().prefix("api-migrate-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let target = folder.path().join("api.db");
    (folder, target)
}

fn left_in(folder: &Path) -> Vec<String> {
    std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect()
}

async fn outside(path: &Path) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(path).foreign_keys(true)).await.unwrap()
}

#[tokio::test]
async fn every_table_moves_and_the_new_file_answers_like_postgres() {
    let Some(source) = seeded().await else { return };
    let (folder, target) = workspace();
    let migrated = migrate_postgres(&source.url, &target).await.unwrap();
    for (table, rows) in &migrated.rows {
        assert!(*rows > 0, "{table}에 옮긴 줄이 없다");
    }
    assert_eq!((migrated.verified.accounts, migrated.verified.closing_accounts), (2, 0));
    let source_records: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_log").fetch_one(&source.pool).await.unwrap();
    assert_eq!(i64::try_from(migrated.verified.audit_records).unwrap(), source_records);
    assert!(source_records > 2);
    assert_eq!(left_in(folder.path()), ["api.db"]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o600);
    }
    assert_eq!(verify_copy(&source.url, &target).await.unwrap(), migrated.verified);

    let moved = Store::sqlite(&target, GROUP_COMMIT).await.unwrap();
    let (old, id) = (&source.store, source.account);
    assert_eq!(moved.touch_session(SESSION, 100).await.unwrap(), old.touch_session(SESSION, 100).await.unwrap());
    assert!(moved.touch_session(SESSION, 100).await.unwrap().is_some());
    assert_eq!(moved.assigned_cell(id).await.unwrap(), old.assigned_cell(id).await.unwrap());
    assert_eq!(moved.documents(id, DocumentKind::Layouts).await.unwrap(), old.documents(id, DocumentKind::Layouts).await.unwrap());
    assert_eq!(moved.changes(id, 0, 100).await.unwrap(), old.changes(id, 0, 100).await.unwrap());
    assert_eq!(moved.audit_page(id, 0, 100).await.unwrap(), old.audit_page(id, 0, 100).await.unwrap());
    assert_eq!(moved.lease(id).await.unwrap(), old.lease(id).await.unwrap());
    assert_eq!(moved.accumulate_runs(id, 10).await.unwrap(), old.accumulate_runs(id, 10).await.unwrap());
    assert_eq!(moved.accumulate_claim(id, "rule-0001", RUN_DATE).await.unwrap(), old.accumulate_claim(id, "rule-0001", RUN_DATE).await.unwrap());
    assert_eq!(moved.vault_blob(id).await.unwrap(), old.vault_blob(id).await.unwrap());
    assert_eq!(moved.heatmap_catalog().await.unwrap(), old.heatmap_catalog().await.unwrap());
    assert_eq!(moved.heatmap_catalog_versions().await.unwrap(), old.heatmap_catalog_versions().await.unwrap());
    assert_eq!(moved.signup_settings().await.unwrap(), old.signup_settings().await.unwrap());
    assert_eq!(moved.terms_acceptance(id).await.unwrap(), old.terms_acceptance(id).await.unwrap());
    let keys = [IdempotencyKey::parse("migrate-open-order-0001").unwrap(), IdempotencyKey::parse("migrate-sent-order-0001").unwrap()];
    assert_eq!(moved.order_ledger(id, &keys, 200).await.unwrap(), old.order_ledger(id, &keys, 200).await.unwrap());
    moved.append_audit(id, 300, None, AuditEvent::Login { provider: LoginProvider::Google }).await.unwrap();
    drop(moved);

    let pool = outside(&target).await;
    let day: i64 = sqlx::query_scalar("SELECT day FROM ai_usage_days").fetch_one(&pool).await.unwrap();
    let expected_day: i32 = sqlx::query_scalar("SELECT DATE '2027-01-18' - DATE '1970-01-01'").fetch_one(&source.pool).await.unwrap();
    assert_eq!(day, i64::from(expected_day));
    for table in ["ai_budget_days", "ai_reservations", "ai_events"] {
        let found: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT day FROM {table}"))).fetch_one(&pool).await.unwrap();
        assert_eq!(found, day, "{table}");
    }
    let sent: Vec<(String, Option<i64>, bool, String)> = sqlx::query_as("SELECT idempotency_key, send_started_at_ms, lapsed, kind FROM order_intents ORDER BY idempotency_key").fetch_all(&pool).await.unwrap();
    assert_eq!(sent.iter().map(|row| (row.1, row.2, row.3.as_str())).collect::<Vec<_>>(), [(None, false, "place"), (Some(132), false, "place")]);
    let derived = sqlx::query("SELECT at_ms, event_type FROM audit_log WHERE account_id = $1 AND seq = 1").bind(id.as_bytes().as_slice()).fetch_one(&pool).await.unwrap();
    assert_eq!((derived.get::<i64, _>("at_ms"), derived.get::<String, _>("event_type").as_str()), (120, "login"));
    let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_logins").fetch_one(&pool).await.unwrap();
    assert_eq!(pending, 0);
    assert_eq!(verify_database(&target).await.unwrap().audit_records, migrated.verified.audit_records + 1);
}

#[tokio::test]
async fn a_broken_source_chain_fails_the_move_and_leaves_no_file() {
    let Some(source) = seeded().await else { return };
    let (folder, target) = workspace();
    sqlx::query("UPDATE accounts SET audit_head = $1 WHERE id = $2").bind([1u8; 32].as_slice()).bind(source.account.as_bytes().as_slice()).execute(&source.pool).await.unwrap();
    let failed = migrate_postgres(&source.url, &target).await.unwrap_err();
    assert!(matches!(failed, MigrateError::Check(CheckError::Head { .. })), "{failed}");
    assert_eq!(left_in(folder.path()), Vec::<String>::new());
}

#[tokio::test]
async fn an_unknown_column_stops_the_move_before_anything_is_copied() {
    let Some(source) = seeded().await else { return };
    let (folder, target) = workspace();
    sqlx::query("ALTER TABLE sessions ADD COLUMN surprise INTEGER").execute(&source.pool).await.unwrap();
    let failed = migrate_postgres(&source.url, &target).await.unwrap_err();
    assert!(matches!(failed, MigrateError::SourceSchema(_)), "{failed}");
    assert_eq!(left_in(folder.path()), Vec::<String>::new());
}

#[tokio::test]
async fn an_existing_target_is_never_overwritten() {
    let Some(source) = seeded().await else { return };
    let (folder, target) = workspace();
    for taken in [target.clone(), folder.path().join("api.db-wal")] {
        std::fs::write(&taken, b"keep").unwrap();
        let failed = migrate_postgres(&source.url, &target).await.unwrap_err();
        assert!(matches!(&failed, MigrateError::Taken(path) if *path == taken), "{failed}");
        assert_eq!(std::fs::read(&taken).unwrap(), b"keep");
        std::fs::remove_file(&taken).unwrap();
    }
}

#[tokio::test]
async fn verification_notices_each_kind_of_difference_from_postgres() {
    let Some(source) = seeded().await else { return };
    let (folder, target) = workspace();
    migrate_postgres(&source.url, &target).await.unwrap();
    let changes = [
        ("DELETE FROM sessions", "sessions 줄 수"),
        ("UPDATE accounts SET order_version = order_version + 1", "계정별 계수기"),
        ("UPDATE order_intents SET command = command || ' ' WHERE send_started_at_ms IS NULL", "열린 주문 행"),
        ("UPDATE documents SET body = '{\"name\":\"다름\"}' WHERE id = 'main'", "layouts 문서 본문"),
    ];
    for (index, (change, expected)) in changes.into_iter().enumerate() {
        let tampered = folder.path().join(format!("tampered-{index}.db"));
        std::fs::copy(&target, &tampered).unwrap();
        let pool = outside(&tampered).await;
        assert!(sqlx::query(change).execute(&pool).await.unwrap().rows_affected() > 0, "{change}");
        pool.close().await;
        let failed = verify_copy(&source.url, &tampered).await.unwrap_err();
        assert!(matches!(&failed, MigrateError::Mismatch(what) if what.starts_with(expected)), "{change}: {failed}");
    }
}
