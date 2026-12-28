use crate::common;

use api::clock::ManualClock;
use api::config::{ApiConfig, PublicUrl};
use api::store::Store;
use common::Browser;
use contract::ticket::{AccountId, TicketSigner};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::Arc;

const BEFORE_REPORT_AUTHOR: i64 = 25;
const SEEDED_AT: i64 = common::START_SECS;
const OPERATOR_SESSION: &str = "report-author-migration-operator-session-01";

#[tokio::test]
async fn reports_made_before_the_author_columns_are_listed_and_take_the_author_of_a_remaining_target() {
    let folder = tempfile::Builder::new().prefix("api-report-author-").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let path = folder.path().join("api.db");
    let mut earlier = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true)).await.unwrap();
    let mut migrations = sqlx::migrate!("./migrations-sqlite");
    migrations.migrations = Cow::Owned(migrations.migrations.iter().filter(|migration| migration.version <= BEFORE_REPORT_AUTHOR).cloned().collect());
    migrations.run(&mut earlier).await.unwrap();
    let operator = AccountId::from_bytes([1; 16]);
    sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key) VALUES ($1, 'google', $2, $3)").bind(vec![1u8; 16]).bind(SEEDED_AT).bind(vec![1u8; 32]).execute(&mut earlier).await.unwrap();
    sqlx::query("INSERT INTO sessions (token_hash, account_id, created_at, last_used_at) VALUES ($1, $2, $3, $3)").bind(Sha256::digest(OPERATOR_SESSION.as_bytes()).to_vec()).bind(vec![1u8; 16]).bind(SEEDED_AT).execute(&mut earlier).await.unwrap();
    for statement in [
        "INSERT INTO community_posts (id, kind, category, title, body, author_account, author_name_snapshot, pinned_notice, editor_pick, hidden, hidden_reason, auto_folded, report_reviewed_at_ms, vote_count, comment_count, report_count, created_at_ms, updated_at_ms) VALUES ('pst_kept', 'analysis', 'analysis', '남은 글', '본문', 'post-author', '글쓴이', 0, 0, 0, NULL, 0, NULL, 0, 1, 1, 1, 1)",
        "INSERT INTO community_comments (id, post_id, body, author_account, author_name_snapshot, hidden, hidden_reason, created_at_ms) VALUES ('cmt_kept', 'pst_kept', '남은 댓글', 'comment-author', '댓글쓴이', 0, NULL, 1)",
        "INSERT INTO community_chat_messages (id, account_id, author_name_snapshot, body, hidden, deleted_at_ms, created_at_ms) VALUES (7, 'chat-author', '말한이', '남은 채팅', 0, NULL, 1)",
    ] {
        sqlx::query(statement).execute(&mut earlier).await.unwrap();
    }
    for (id, kind, target) in [("rpt_post", "post", "pst_kept"), ("rpt_comment", "comment", "cmt_kept"), ("rpt_chat", "chat", "7"), ("rpt_gone", "post", "pst_gone")] {
        sqlx::query("INSERT INTO community_reports (id, target_kind, target_id, reporter_account, reason, status, created_at_ms, reviewed_by, reviewed_at_ms) VALUES ($1, $2, $3, 'reporter', '광고', 'open', $4, NULL, NULL)")
            .bind(id)
            .bind(kind)
            .bind(target)
            .bind(SEEDED_AT * 1_000)
            .execute(&mut earlier)
            .await
            .unwrap();
    }
    earlier.close().await.unwrap();

    let store = Store::sqlite(&path, common::GROUP_COMMIT).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut config = ApiConfig {
        public_url: PublicUrl::parse(&base).unwrap(),
        google: None,
        naver: None,
        max_accounts: 100,
        pending_login_limit: 100,
        vault_origin: None,
        internal_token: None,
        catalog_editors: Default::default(),
        operator: Default::default(),
        catalog_token: None,
        visitor_access: Default::default(),
    };
    config.operator.accounts.insert(operator);
    let app = api::router_with_reads(config, store, TicketSigner::from_seed(&common::TICKET_SEED).unwrap(), Arc::new(ManualClock::new(SEEDED_AT * 1_000)), None);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut browser = Browser { http: reqwest::Client::new(), base: base.clone(), cookies: BTreeMap::from([("tikk_session".to_owned(), OPERATOR_SESSION.to_owned())]), set_cookies: Vec::new() };

    let response = browser.get(&format!("{base}/v1/ops/community/reports")).await;
    assert_eq!(response.status(), 200);
    let listed: Value = response.json().await.unwrap();
    let mut authors: Vec<Value> = listed["reports"].as_array().unwrap().iter().map(|report| json!([report["id"], report["targetAuthorAccount"], report["targetAuthorName"]])).collect();
    authors.sort_by_key(|row| row[0].as_str().map(str::to_owned));
    assert_eq!(
        authors,
        vec![
            json!(["rpt_chat", "chat-author", "말한이"]),
            json!(["rpt_comment", "comment-author", "댓글쓴이"]),
            json!(["rpt_gone", null, null]),
            json!(["rpt_post", "post-author", "글쓴이"]),
        ]
    );
}
