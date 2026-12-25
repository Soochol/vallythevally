use crate::common;

use api::store::{IdentityEntry, Store, TermsVersion};
use contract::session::LoginProvider;
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use sqlx::{AssertSqlSafe, Row};
use std::collections::BTreeMap;
use std::path::Path;

const BEFORE_EMAIL_LOGIN: i64 = 16;
const SEEDED_AT: i64 = common::START_SECS;

async fn open_raw(path: &Path) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(path).create_if_missing(true).foreign_keys(true).pragma("recursive_triggers", "ON")).await.unwrap()
}

async fn columns(pool: &SqlitePool) -> BTreeMap<String, Vec<String>> {
    let tables: Vec<String> = sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_sqlx_migrations'").fetch_all(pool).await.unwrap();
    let mut found = BTreeMap::new();
    for table in tables {
        let names: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info($1) ORDER BY name").bind(&table).fetch_all(pool).await.unwrap();
        found.insert(table, names);
    }
    found
}

async fn rows(pool: &SqlitePool, columns: &BTreeMap<String, Vec<String>>) -> BTreeMap<String, Vec<String>> {
    let mut found = BTreeMap::new();
    for (table, names) in columns {
        let quoted = names.iter().map(|name| format!("quote(\"{name}\")")).collect::<Vec<_>>().join(" || '|' || ");
        let statement = format!("SELECT {quoted} AS line FROM \"{table}\" ORDER BY line");
        let lines = sqlx::query(AssertSqlSafe(statement)).fetch_all(pool).await.unwrap();
        found.insert(table.clone(), lines.into_iter().map(|row| row.get::<String, _>("line")).collect());
    }
    found
}

async fn seed(pool: &SqlitePool) {
    for (id, provider, email) in [(1u8, "google", "Member@Example.test"), (2, "naver", "naver@example.test"), (3, "naver", "leaving@example.test")] {
        let account = vec![id; 16];
        sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key, nickname, email, terms_version, terms_accepted_at) VALUES ($1, $2, $3, $4, '별빛', $5, '2026-12-28', $3)")
            .bind(&account)
            .bind(provider)
            .bind(SEEDED_AT)
            .bind(vec![id; 32])
            .bind(email)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ($1, $2, $3)").bind(provider).bind(format!("subject-{id}")).bind(&account).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO sessions (token_hash, account_id, created_at, last_used_at) VALUES ($1, $2, $3, $3)").bind(vec![id; 32]).bind(&account).bind(SEEDED_AT).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) VALUES ($1, 'settings', 'singleton', 1, 0, '{}', 2, 1, 5)").bind(&account).execute(pool).await.unwrap();
        sqlx::query("INSERT INTO audit_log (account_id, seq, prev_hash, hash, entry, at_ms, event_type) VALUES ($1, 1, $2, $3, '{}', 5, 'login')").bind(&account).bind(vec![0u8; 32]).bind(vec![id; 32]).execute(pool).await.unwrap();
    }
    sqlx::query("INSERT INTO account_closures (account_id) VALUES ($1)").bind(vec![3u8; 16]).execute(pool).await.unwrap();
    sqlx::query("INSERT INTO pending_logins (idp_state, provider, browser_hash, nonce, expires_at) VALUES ('state', 'naver', x'01', 'nonce', $1)").bind(SEEDED_AT + 600).execute(pool).await.unwrap();
}

#[tokio::test]
async fn the_email_login_migration_keeps_every_existing_row_and_google_and_naver_keep_working() {
    let folder = tempfile::Builder::new().prefix("api-migration-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let earlier = folder.path().join("earlier");
    std::fs::create_dir(&earlier).unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations-sqlite");
    for entry in std::fs::read_dir(&source).unwrap() {
        let name = entry.unwrap().file_name();
        let version: i64 = name.to_str().unwrap().split('_').next().unwrap().parse().unwrap();
        if version <= BEFORE_EMAIL_LOGIN {
            std::fs::copy(source.join(&name), earlier.join(&name)).unwrap();
        }
    }
    let path = folder.path().join("api.db");
    let pool = open_raw(&path).await;
    Migrator::new(earlier.as_path()).await.unwrap().run(&pool).await.unwrap();
    seed(&pool).await;
    let columns_before = columns(&pool).await;
    let rows_before = rows(&pool, &columns_before).await;
    assert_eq!(rows_before["accounts"].len(), 3);

    sqlx::migrate!("./migrations-sqlite").run(&pool).await.unwrap();

    let mut kept = rows_before;
    let kinds = kept.get_mut("document_kinds").unwrap();
    kinds.push("'custom_indicators'".to_owned());
    kinds.sort();
    assert_eq!(rows(&pool, &columns_before).await, kept);
    let violations = sqlx::query("PRAGMA foreign_key_check").fetch_all(&pool).await.unwrap();
    assert!(violations.is_empty());
    let closing = sqlx::query("UPDATE accounts SET nickname = 'x' WHERE id = $1").bind(vec![3u8; 16]).execute(&pool).await;
    assert!(closing.unwrap_err().to_string().contains("account_closing"));
    let closing = sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ('email', 'leaving@example.test', $1)").bind(vec![3u8; 16]).execute(&pool).await;
    assert!(closing.unwrap_err().to_string().contains("account_closing"));
    let second_method = sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ('email', 'member@example.test', $1)").bind(vec![1u8; 16]).execute(&pool).await;
    assert!(second_method.is_ok());
    let same_method_twice = sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ('email', 'another@example.test', $1)").bind(vec![1u8; 16]).execute(&pool).await;
    assert!(same_method_twice.is_err());
    pool.close().await;

    let store = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();
    let version = TermsVersion::parse("2027-01-01").unwrap();
    for (provider, subject, id) in [(LoginProvider::Google, "subject-1", 1u8), (LoginProvider::Naver, "subject-2", 2)] {
        let entry = store.enter_identity(provider, subject, SEEDED_AT, 10, &version).await.unwrap();
        assert!(matches!(entry, IdentityEntry::Existing(account) if account.as_bytes() == &[id; 16]));
    }
    let entry = store.enter_identity(LoginProvider::Google, "new-subject", SEEDED_AT, 10, &version).await.unwrap();
    assert!(matches!(entry, IdentityEntry::Created(_)));
}
