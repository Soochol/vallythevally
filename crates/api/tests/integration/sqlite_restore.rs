use crate::common;

use api::documents::Mutation;
use api::store::{CheckError, IdentityEntry, NewOrderIntent, RESTORE_VERSION_JUMP, RestoreError, Store, TermsVersion, restore_database, verify_database};
use common::{GROUP_COMMIT, TestStore};
use contract::SymbolCode;
use contract::audit::{AuditEvent, OrderAuditOrigin};
use contract::documents::DocumentKind;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue};
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::path::{Path, PathBuf};

const SESSION: &str = "restored-session-token";

async fn outside(path: &Path) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(path).foreign_keys(true)).await.unwrap()
}

fn order() -> NewOrderIntent {
    let target = BrokerAccountRef { broker: contract::Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() };
    let command = OrderCommand::Place { target, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1, funding: contract::gateway::OrderFunding::Cash };
    NewOrderIntent { key: IdempotencyKey::parse("restore-open-order-0001").unwrap(), command, origin: OrderAuditOrigin::Web, confirm_high_value: false }
}

async fn used_store() -> (TestStore, AccountId) {
    let store = common::sqlite_store().await;
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, "restored", 1, 10, &terms).await.unwrap() else { panic!("새 계정이어야 한다") };
    store.insert_session(SESSION, account, LoginProvider::Google, 100).await.unwrap();
    store.mutate_document(account, DocumentKind::Layouts, "main", Mutation::Put { read_version: 0, body: serde_json::json!({"v": 1}) }, 110).await.unwrap();
    store.append_audit(account, 120, None, AuditEvent::Login { provider: LoginProvider::Google }).await.unwrap();
    store.record_order_intent(account, None, order(), 130).await.unwrap();
    (store, account)
}

async fn backed_up(store: &TestStore) -> (tempfile::TempDir, PathBuf) {
    let folder = tempfile::Builder::new().prefix("api-restore-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let backup = folder.path().join("backup.db");
    let pool = outside(&store.database.sqlite_path().unwrap()).await;
    sqlx::query("VACUUM INTO $1").bind(backup.to_str().unwrap()).execute(&pool).await.unwrap();
    (folder, backup)
}

fn names(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

#[tokio::test]
async fn a_restored_file_keeps_logins_and_outruns_everything_clients_saw_after_the_backup() {
    let (live, account) = used_store().await;
    let (folder, backup) = backed_up(&live).await;
    let backed_up_head = live.changes(account, 0, 100).await.unwrap().head;
    let backed_up_ledger = live.order_ledger(account, &[], 140).await.unwrap().snapshot.version;
    for round in 0..3 {
        live.mutate_document(account, DocumentKind::Layouts, "lost", Mutation::Put { read_version: round, body: serde_json::json!({}) }, 150).await.unwrap();
    }
    let seen_head = live.changes(account, 0, 100).await.unwrap().head;
    let seen_ledger = live.order_ledger(account, &[], 160).await.unwrap().snapshot.version;

    let target = folder.path().join("restored.db");
    let verified = restore_database(&backup, &target).await.unwrap();
    assert_eq!((verified.accounts, verified.closing_accounts), (1, 0));
    assert!(verified.audit_records >= 1);
    assert_eq!(names(folder.path()), ["backup.db", "restored.db"]);

    let restored = Store::sqlite(&target, GROUP_COMMIT).await.unwrap();
    assert!(restored.touch_session(SESSION, 170).await.unwrap().is_some());
    let ledger = restored.order_ledger(account, &[], 170).await.unwrap().snapshot.version;
    assert_eq!(ledger, backed_up_ledger + RESTORE_VERSION_JUMP);
    assert!(ledger > seen_ledger);
    for cursor in [1, backed_up_head, seen_head] {
        let page = restored.changes(account, cursor, 100).await.unwrap();
        assert!(page.resync, "커서 {cursor}");
        assert_eq!(page.head, backed_up_head + RESTORE_VERSION_JUMP);
    }
    let head = backed_up_head + RESTORE_VERSION_JUMP;
    assert!(!restored.changes(account, head, 100).await.unwrap().resync);
    restored.mutate_document(account, DocumentKind::Layouts, "after", Mutation::Put { read_version: 0, body: serde_json::json!({}) }, 180).await.unwrap();
    let after = restored.changes(account, head, 100).await.unwrap();
    assert_eq!((after.resync, after.head, after.changes.len()), (false, head + 1, 1));
    restored.append_audit(account, 190, None, AuditEvent::Login { provider: LoginProvider::Google }).await.unwrap();
    drop(restored);
    assert_eq!(verify_database(&target).await.unwrap().audit_records, verified.audit_records + 1);
}

#[tokio::test]
async fn a_backup_with_a_broken_chain_or_a_taken_target_produces_no_file() {
    let (live, account) = used_store().await;
    let (folder, backup) = backed_up(&live).await;
    let target = folder.path().join("restored.db");
    std::fs::write(&target, b"keep").unwrap();
    let refused = restore_database(&backup, &target).await.unwrap_err();
    assert!(matches!(refused, RestoreError::Taken(_)), "{refused}");
    assert_eq!(std::fs::read(&target).unwrap(), b"keep");
    std::fs::remove_file(&target).unwrap();

    let missing = restore_database(&folder.path().join("nowhere.db"), &target).await.unwrap_err();
    assert!(matches!(missing, RestoreError::NoBackup(_)), "{missing}");

    let pool = outside(&backup).await;
    sqlx::query("DROP TRIGGER audit_log_no_update").execute(&pool).await.unwrap();
    sqlx::query("UPDATE audit_log SET entry = entry || ' ' WHERE account_id = $1 AND seq = 1").bind(account.as_bytes().as_slice()).execute(&pool).await.unwrap();
    pool.close().await;
    let broken = restore_database(&backup, &target).await.unwrap_err();
    assert!(matches!(broken, RestoreError::Check(CheckError::Chain { after_seq: 0, .. })), "{broken}");
    assert_eq!(names(folder.path()), ["backup.db"]);
}

#[tokio::test]
async fn verification_passes_over_an_account_whose_deletion_was_cut_short() {
    let (live, account) = used_store().await;
    let path = live.database.sqlite_path().unwrap();
    let pool = outside(&path).await;
    sqlx::query("INSERT INTO account_closures (account_id) VALUES ($1)").bind(account.as_bytes().as_slice()).execute(&pool).await.unwrap();
    sqlx::query("DELETE FROM audit_log WHERE account_id = $1 AND seq = 1").bind(account.as_bytes().as_slice()).execute(&pool).await.unwrap();
    let verified = verify_database(&path).await.unwrap();
    assert_eq!((verified.accounts, verified.closing_accounts, verified.audit_records), (1, 1, 0));
}

#[tokio::test]
async fn verify_and_restore_never_checkpoint_or_modify_an_uncheckpointed_wal_database() {
    let (live, _account) = used_store().await;
    let live_path = live.database.sqlite_path().unwrap();
    let snap_dir = tempfile::Builder::new().prefix("api-wal-snap-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = snap_dir.path().join("api.db");
    let wal = PathBuf::from(format!("{}-wal", path.display()));
    let shm = PathBuf::from(format!("{}-shm", path.display()));
    std::fs::copy(&live_path, &path).unwrap();
    std::fs::copy(format!("{}-wal", live_path.display()), &wal).unwrap();
    std::fs::copy(format!("{}-shm", live_path.display()), &shm).unwrap();
    drop(live);
    assert!(wal.is_file() && std::fs::metadata(&wal).unwrap().len() > 0);
    assert!(shm.is_file());
    let db_before = std::fs::read(&path).unwrap();
    let wal_before = std::fs::read(&wal).unwrap();

    let verified = verify_database(&path).await.unwrap();
    assert_eq!(verified.accounts, 1);
    assert!(verified.audit_records >= 1);
    assert!(std::fs::read(&path).unwrap() == db_before, "verify_database가 api.db 바이트를 바꿨다");
    assert!(wal.is_file(), "verify_database가 -wal을 지웠다");
    assert!(std::fs::read(&wal).unwrap() == wal_before, "verify_database가 -wal을 바꿨다");
    assert!(shm.is_file(), "verify_database가 -shm을 지웠다");

    let out_dir = tempfile::Builder::new().prefix("api-restore-ro-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let restored = out_dir.path().join("restored.db");
    let copied = restore_database(&path, &restored).await.unwrap();
    assert_eq!(copied.accounts, 1);
    assert!(std::fs::read(&path).unwrap() == db_before, "restore_database가 원본 api.db 바이트를 바꿨다");
    assert!(wal.is_file(), "restore_database가 원본 -wal을 지웠다");
    assert!(std::fs::read(&wal).unwrap() == wal_before, "restore_database가 원본 -wal을 바꿨다");
    assert!(shm.is_file(), "restore_database가 원본 -shm을 지웠다");
}

#[cfg(unix)]
#[tokio::test]
async fn verify_and_restore_work_on_readonly_dirs_and_wal_without_shm_without_creating_sidecars() {
    use std::os::unix::fs::PermissionsExt;

    let (live, _account) = used_store().await;
    let live_path = live.database.sqlite_path().unwrap();
    let wal_dir = tempfile::Builder::new().prefix("api-wal-noshm-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let wal_db = wal_dir.path().join("api.db");
    let wal_sidecar = PathBuf::from(format!("{}-wal", wal_db.display()));
    std::fs::copy(&live_path, &wal_db).unwrap();
    std::fs::copy(format!("{}-wal", live_path.display()), &wal_sidecar).unwrap();

    let single_dir = tempfile::Builder::new().prefix("api-single-wal-ro-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let single_db = single_dir.path().join("backup.db");
    let live_pool = outside(&live_path).await;
    sqlx::raw_sql("PRAGMA wal_checkpoint(TRUNCATE)").execute(&live_pool).await.unwrap();
    live_pool.close().await;
    std::fs::copy(&live_path, &single_db).unwrap();
    drop(live);

    let wal_db_before = std::fs::read(&wal_db).unwrap();
    let wal_sidecar_before = std::fs::read(&wal_sidecar).unwrap();
    let verified = verify_database(&wal_db).await.unwrap();
    assert_eq!(verified.accounts, 1);
    assert!(verified.audit_records >= 1);
    assert_eq!(names(wal_dir.path()), ["api.db", "api.db-wal"]);
    assert!(std::fs::read(&wal_db).unwrap() == wal_db_before);
    assert!(std::fs::read(&wal_sidecar).unwrap() == wal_sidecar_before);

    let out_dir = tempfile::Builder::new().prefix("api-restore-ro-out-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    std::fs::set_permissions(&wal_db, std::fs::Permissions::from_mode(0o444)).unwrap();
    std::fs::set_permissions(&wal_sidecar, std::fs::Permissions::from_mode(0o444)).unwrap();
    std::fs::set_permissions(wal_dir.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
    let wal_check = verify_database(&wal_db).await;
    let wal_restore = restore_database(&wal_db, &out_dir.path().join("from-wal.db")).await;
    std::fs::set_permissions(wal_dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::set_permissions(&wal_db, std::fs::Permissions::from_mode(0o600)).unwrap();
    std::fs::set_permissions(&wal_sidecar, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(wal_check.unwrap().accounts, 1);
    assert_eq!(wal_restore.unwrap().accounts, 1);
    assert_eq!(names(wal_dir.path()), ["api.db", "api.db-wal"]);

    std::fs::set_permissions(&single_db, std::fs::Permissions::from_mode(0o444)).unwrap();
    std::fs::set_permissions(single_dir.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
    let single_check = verify_database(&single_db).await;
    let single_restore = restore_database(&single_db, &out_dir.path().join("from-single.db")).await;
    std::fs::set_permissions(single_dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::set_permissions(&single_db, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(single_check.unwrap().accounts, 1);
    assert_eq!(single_restore.unwrap().accounts, 1);
    assert_eq!(names(single_dir.path()), ["backup.db"]);
}

#[cfg(unix)]
#[tokio::test]
async fn symlinked_wal_databases_include_uncheckpointed_wal_and_catch_wal_tampering() {
    let (live, account) = used_store().await;
    let live_path = live.database.sqlite_path().unwrap();
    let snap_dir = tempfile::Builder::new().prefix("api-wal-symlink-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let real_db = snap_dir.path().join("api.db");
    let real_wal = PathBuf::from(format!("{}-wal", real_db.display()));
    std::fs::copy(&live_path, &real_db).unwrap();
    std::fs::copy(format!("{}-wal", live_path.display()), &real_wal).unwrap();
    drop(live);
    assert!(std::fs::metadata(&real_wal).unwrap().len() > 0);

    let link_dir = tempfile::Builder::new().prefix("api-wal-link-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let link = link_dir.path().join("latest.db");
    std::os::unix::fs::symlink(&real_db, &link).unwrap();

    let verified = verify_database(&link).await.unwrap();
    assert_eq!(verified.accounts, 1);
    assert!(verified.audit_records >= 1);
    let out_dir = tempfile::Builder::new().prefix("api-wal-link-out-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let restored = out_dir.path().join("restored.db");
    let copied = restore_database(&link, &restored).await.unwrap();
    assert_eq!(copied.accounts, 1);

    let tamper_pool = outside(&real_db).await;
    sqlx::raw_sql("PRAGMA wal_autocheckpoint = 0").execute(&tamper_pool).await.unwrap();
    sqlx::query("DROP TRIGGER audit_log_no_update").execute(&tamper_pool).await.unwrap();
    sqlx::query("UPDATE audit_log SET entry = entry || ' ' WHERE account_id = $1 AND seq = 1").bind(account.as_bytes().as_slice()).execute(&tamper_pool).await.unwrap();
    let broken = verify_database(&link).await.unwrap_err();
    assert!(matches!(broken, CheckError::Chain { after_seq: 0, .. }), "{broken}");
    tamper_pool.close().await;
}

#[tokio::test]
async fn verify_and_restore_survive_concurrent_wal_checkpoints_on_a_live_database() {
    let (live, account) = used_store().await;
    let path = live.database.sqlite_path().unwrap();
    let writer_store = (*live).clone();
    let checkpoint_path = path.clone();
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writer_stop = stop.clone();
    let writer = tokio::spawn(async move {
        let mut version = 1_i64;
        while !writer_stop.load(std::sync::atomic::Ordering::Relaxed) {
            let body = serde_json::json!({"v": version, "pad": "x".repeat(256)});
            let _ = writer_store.mutate_document(account, DocumentKind::Layouts, "main", Mutation::Put { read_version: version, body }, 200 + version).await;
            version += 1;
        }
    });
    let checkpoint_stop = stop.clone();
    let checkpointer = tokio::spawn(async move {
        let pool = outside(&checkpoint_path).await;
        let mut round = 0_u32;
        while !checkpoint_stop.load(std::sync::atomic::Ordering::Relaxed) {
            let mode = if round.is_multiple_of(2) { "PRAGMA wal_checkpoint(PASSIVE)" } else { "PRAGMA wal_checkpoint(RESTART)" };
            let _ = sqlx::raw_sql(mode).execute(&pool).await;
            round = round.wrapping_add(1);
            tokio::task::yield_now().await;
        }
        pool.close().await;
    });
    let out_dir = tempfile::Builder::new().prefix("api-live-restore-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    for round in 0..10 {
        let verified = verify_database(&path).await.unwrap();
        assert_eq!(verified.accounts, 1);
        let target = out_dir.path().join(format!("restored-{round}.db"));
        let copied = restore_database(&path, &target).await.unwrap();
        assert_eq!(copied.accounts, 1);
    }
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    writer.await.unwrap();
    checkpointer.await.unwrap();
}

#[tokio::test]
async fn verify_and_restore_roll_back_hot_rollback_journals_without_restoring_uncommitted_rows() {
    let (live, account) = used_store().await;
    let (folder, backup) = backed_up(&live).await;
    drop(live);

    let live_del = folder.path().join("delete_mode.db");
    std::fs::copy(&backup, &live_del).unwrap();
    let mut writer = sqlx::SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&live_del).foreign_keys(true)).await.unwrap();
    sqlx::raw_sql("PRAGMA journal_mode = DELETE; PRAGMA cache_size = 1;").execute(&mut writer).await.unwrap();
    sqlx::raw_sql("BEGIN IMMEDIATE").execute(&mut writer).await.unwrap();
    for index in 0..30_i64 {
        let id = format!("uncommitted-{index}");
        let body = serde_json::json!({"pad": "u".repeat(4_096)}).to_string();
        sqlx::query("INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) VALUES ($1, 'layouts', $2, 1, 0, $3, 4120, $4, 500)")
            .bind(account.as_bytes().as_slice())
            .bind(&id)
            .bind(&body)
            .bind(100 + index)
            .execute(&mut writer)
            .await
            .unwrap();
    }
    let live_journal = PathBuf::from(format!("{}-journal", live_del.display()));
    assert!(live_journal.is_file() && std::fs::metadata(&live_journal).unwrap().len() > 0);

    let crash_dir = tempfile::Builder::new().prefix("api-hot-journal-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let crashed = crash_dir.path().join("crashed.db");
    let crashed_journal = PathBuf::from(format!("{}-journal", crashed.display()));
    std::fs::copy(&live_del, &crashed).unwrap();
    std::fs::copy(&live_journal, &crashed_journal).unwrap();
    sqlx::raw_sql("ROLLBACK").execute(&mut writer).await.unwrap();
    writer.close().await.unwrap();

    let db_before = std::fs::read(&crashed).unwrap();
    let journal_before = std::fs::read(&crashed_journal).unwrap();

    let verified = verify_database(&crashed).await.unwrap();
    assert_eq!(verified.accounts, 1);
    assert_eq!(std::fs::read(&crashed).unwrap(), db_before);
    assert_eq!(std::fs::read(&crashed_journal).unwrap(), journal_before);

    let out_dir = tempfile::Builder::new().prefix("api-hot-journal-out-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let target = out_dir.path().join("restored.db");
    let copied = restore_database(&crashed, &target).await.unwrap();
    assert_eq!(copied.accounts, 1);
    assert_eq!(std::fs::read(&crashed).unwrap(), db_before);
    assert_eq!(std::fs::read(&crashed_journal).unwrap(), journal_before);

    let restored_pool = outside(&target).await;
    let leaked: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM documents WHERE id LIKE 'uncommitted-%'").fetch_one(&restored_pool).await.unwrap();
    assert_eq!(leaked, 0);
    restored_pool.close().await;
}

#[tokio::test]
async fn restore_database_succeeds_when_backup_contains_a_closing_account() {
    let (live, account) = used_store().await;
    let path = live.database.sqlite_path().unwrap();
    let pool = outside(&path).await;
    sqlx::query("INSERT INTO account_closures (account_id) VALUES ($1)").bind(account.as_bytes().as_slice()).execute(&pool).await.unwrap();
    pool.close().await;
    let out_dir = tempfile::Builder::new().prefix("api-closing-restore-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let target = out_dir.path().join("restored.db");
    let verified = restore_database(&path, &target).await.unwrap();
    assert_eq!((verified.accounts, verified.closing_accounts), (1, 1));
}

#[tokio::test]
async fn verify_and_restore_accept_legacy_gateway_ticket_refusal_audit_rows() {
    use contract::audit::AuditHash;

    let folder = tempfile::Builder::new().prefix("api-restore-gw-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let store = Store::sqlite(&path, GROUP_COMMIT).await.unwrap();
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, "legacy-gw-audit", 1, 10, &terms).await.unwrap() else { panic!("새 계정이어야 한다") };
    drop(store);

    let legacy_entry = r#"{"seq":1,"atMs":115,"event":{"type":"ticket_refused","audience":"gw"}}"#;
    let first_hash = AuditHash::chain(AuditHash::GENESIS, legacy_entry);
    let pool = outside(&path).await;
    sqlx::query("INSERT INTO audit_log (account_id, seq, prev_hash, hash, entry, at_ms, event_type) VALUES ($1, 1, $2, $3, $4, 115, 'ticket_refused')")
        .bind(account.as_bytes().as_slice())
        .bind(AuditHash::GENESIS.as_bytes().as_slice())
        .bind(first_hash.as_bytes().as_slice())
        .bind(legacy_entry)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE accounts SET audit_seq = 1, audit_head = $1 WHERE id = $2").bind(first_hash.as_bytes().as_slice()).bind(account.as_bytes().as_slice()).execute(&pool).await.unwrap();
    pool.close().await;

    let reopened = Store::sqlite(&path, GROUP_COMMIT).await.unwrap();
    reopened.append_audit(account, 120, None, AuditEvent::Login { provider: LoginProvider::Google }).await.unwrap();
    drop(reopened);

    let backup = folder.path().join("backup.db");
    let pool = outside(&path).await;
    sqlx::query("VACUUM INTO $1").bind(backup.to_str().unwrap()).execute(&pool).await.unwrap();
    pool.close().await;

    let verified = verify_database(&backup).await.unwrap();
    assert_eq!((verified.accounts, verified.audit_records), (1, 2));
    let target = folder.path().join("restored.db");
    let restored = restore_database(&backup, &target).await.unwrap();
    assert_eq!((restored.accounts, restored.audit_records), (1, 2));
}
