mod common;

use api::documents::Mutation;
use api::store::{AccountSlot, CheckError, NewOrderIntent, RESTORE_VERSION_JUMP, RestoreError, Store, restore_database, verify_database};
use common::{GROUP_COMMIT, TestStore};
use contract::SymbolCode;
use contract::audit::{AuditEvent, OrderAuditOrigin};
use contract::documents::DocumentKind;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderPrice, OrderSide, OrderVenue};
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::path::{Path, PathBuf};

const SESSION: &str = "restored-session-token";

async fn outside(path: &Path) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(path).foreign_keys(true)).await.unwrap()
}

fn order() -> NewOrderIntent {
    let target = BrokerAccountRef { broker: contract::Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() };
    let command = OrderCommand::Place { target, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 };
    NewOrderIntent { key: IdempotencyKey::parse("restore-open-order-0001").unwrap(), command, origin: OrderAuditOrigin::Web }
}

async fn used_store() -> (TestStore, AccountId) {
    let store = common::sqlite_store().await;
    let AccountSlot::Created(account) = store.account_for_identity(LoginProvider::Google, "restored", 1, 10).await.unwrap() else { panic!("새 계정이어야 한다") };
    store.insert_session(SESSION, account, 100).await.unwrap();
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
