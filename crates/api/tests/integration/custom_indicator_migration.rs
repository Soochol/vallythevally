use crate::common;

use api::store::Store;
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use std::borrow::Cow;

const BEFORE_CUSTOM_INDICATORS: i64 = 18;
const DOCUMENTS: &str = "SELECT kind || '/' || id || ':' || version || ':' || body FROM documents ORDER BY kind, id";

#[tokio::test]
async fn a_database_made_before_custom_indicators_keeps_its_documents_and_accepts_the_new_kind() {
    let folder = tempfile::Builder::new().prefix("api-custom-indicators-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let options = SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true);
    let mut earlier = SqliteConnection::connect_with(&options).await.unwrap();
    let mut migrations = sqlx::migrate!("./migrations-sqlite");
    migrations.migrations = Cow::Owned(migrations.migrations.iter().filter(|migration| migration.version <= BEFORE_CUSTOM_INDICATORS).cloned().collect());
    migrations.run(&mut earlier).await.unwrap();
    let account = vec![7u8; 16];
    sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key) VALUES ($1, 'google', 1, $2)").bind(&account).bind(vec![7u8; 32]).execute(&mut earlier).await.unwrap();
    for (seq, kind) in [(1i64, "strategies"), (2, "layouts")] {
        sqlx::query("INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) VALUES ($1, $2, 'kept', 3, 0, '{}', 2, $3, 1)").bind(&account).bind(kind).bind(seq).execute(&mut earlier).await.unwrap();
    }
    let before: Vec<String> = sqlx::query_scalar(DOCUMENTS).fetch_all(&mut earlier).await.unwrap();
    earlier.close().await.unwrap();

    drop(Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap());

    let mut upgraded = SqliteConnection::connect_with(&options).await.unwrap();
    let after: Vec<String> = sqlx::query_scalar(DOCUMENTS).fetch_all(&mut upgraded).await.unwrap();
    assert_eq!(after, before);
    sqlx::query("INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) VALUES ($1, 'custom_indicators', 'i1', 1, 0, '{}', 2, 3, 1)").bind(&account).execute(&mut upgraded).await.unwrap();
}
