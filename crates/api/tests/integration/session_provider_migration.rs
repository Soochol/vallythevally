use crate::common;

use api::store::Store;
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use sha2::{Digest, Sha256};
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use std::borrow::Cow;

const BEFORE_SESSION_PROVIDER: i64 = 17;
const SEEDED_AT: i64 = common::START_SECS;

#[tokio::test]
async fn a_session_made_before_the_migration_stays_signed_in_and_shows_the_method_that_made_the_account() {
    let folder = tempfile::Builder::new().prefix("api-session-provider-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let mut earlier = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true)).await.unwrap();
    let mut migrations = sqlx::migrate!("./migrations-sqlite");
    migrations.migrations = Cow::Owned(migrations.migrations.iter().filter(|migration| migration.version <= BEFORE_SESSION_PROVIDER).cloned().collect());
    migrations.run(&mut earlier).await.unwrap();
    let accounts = [
        (1u8, "session-made-by-google", LoginProvider::Google, vec![LoginProvider::Email, LoginProvider::Google]),
        (2, "session-made-by-naver", LoginProvider::Naver, vec![LoginProvider::Naver]),
        (3, "session-made-by-email", LoginProvider::Email, vec![LoginProvider::Email, LoginProvider::Naver]),
    ];
    for (id, session, made_by, linked) in &accounts {
        let account = vec![*id; 16];
        sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key) VALUES ($1, $2, $3, $4)").bind(&account).bind(made_by.as_str()).bind(SEEDED_AT).bind(vec![*id; 32]).execute(&mut earlier).await.unwrap();
        for provider in linked {
            sqlx::query("INSERT INTO identities (provider, subject, account_id) VALUES ($1, $2, $3)").bind(provider.as_str()).bind(format!("subject-{id}")).bind(&account).execute(&mut earlier).await.unwrap();
        }
        sqlx::query("INSERT INTO sessions (token_hash, account_id, created_at, last_used_at) VALUES ($1, $2, $3, $3)")
            .bind(Sha256::digest(session.as_bytes()).to_vec())
            .bind(&account)
            .bind(SEEDED_AT)
            .execute(&mut earlier)
            .await
            .unwrap();
    }
    earlier.close().await.unwrap();

    let store = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();
    for (id, session, made_by, linked) in accounts {
        let record = store.touch_session(session, SEEDED_AT + 1).await.unwrap().expect("로그인이 유지된다");
        assert_eq!((record.account, record.provider, record.linked_providers), (AccountId::from_bytes([id; 16]), made_by, linked));
    }
}
