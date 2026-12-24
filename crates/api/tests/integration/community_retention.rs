use crate::common;

use api::clock::{Clock, ManualClock};
use api::community::policy::REPORT_RETENTION_MS;
use api::config::{ApiConfig, PublicUrl};
use api::store::{IdentityEntry, NewPendingLogin, PENDING_LOGIN_SECONDS, Store, TermsVersion};
use common::{Browser, START_SECS, TICKET_SEED, without_auto_advance};
use contract::session::LoginProvider;
use contract::ticket::{AccountId, TicketSigner};
use reqwest::Method;
use serde_json::{Value, json};
use sqlx::Row;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;

const DAY_MS: i64 = 86_400_000;

struct ReportReceipt {
    id: String,
    report_count: i64,
    folded: bool,
}

async fn sql_count(pool: &SqlitePool, query: &'static str) -> i64 {
    without_auto_advance(sqlx::query_scalar::<_, i64>(query).fetch_one(pool)).await.unwrap()
}

async fn wait_for_sql_count(pool: &SqlitePool, query: &'static str, expected: i64) {
    for _ in 0..100 {
        if sql_count(pool, query).await == expected {
            return;
        }
        tokio::task::yield_now().await;
        tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(5))).await.unwrap();
    }
    assert_eq!(sql_count(pool, query).await, expected);
}

async fn post_db_state(pool: &SqlitePool, post_id: &str) -> (i64, i64) {
    without_auto_advance(sqlx::query_as("SELECT report_count, auto_folded FROM community_posts WHERE id = $1").bind(post_id).fetch_one(pool))
        .await
        .unwrap()
}

async fn retention_query_plan(pool: &SqlitePool) -> Vec<String> {
    let rows = without_auto_advance(
        sqlx::query("EXPLAIN QUERY PLAN SELECT EXISTS(SELECT 1 FROM community_reports WHERE COALESCE(reviewed_at_ms, created_at_ms) <= $1)")
            .bind(0_i64)
            .fetch_all(pool),
    )
    .await
    .unwrap();
    rows.into_iter().map(|row| row.try_get::<String, _>("detail").unwrap()).collect()
}

fn paused_browser(base: &str) -> Browser {
    Browser {
        http: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).pool_max_idle_per_host(0).build().unwrap(),
        base: base.to_owned(),
        cookies: BTreeMap::new(),
        set_cookies: Vec::new(),
    }
}

async fn create_account(store: &Store, subject: &str, now_secs: i64) -> AccountId {
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    match store.enter_identity(LoginProvider::Google, subject, now_secs, 100, &terms).await.unwrap() {
        IdentityEntry::Created(account) | IdentityEntry::Existing(account) => account,
        other => panic!("unexpected identity entry: {other:?}"),
    }
}

async fn refresh_session(store: &Store, browser: &mut Browser, account: AccountId, now_secs: i64, serial: &mut u64) {
    *serial += 1;
    let token = format!("report-retention-session-{:018}", *serial);
    assert_eq!(token.len(), 43);
    without_auto_advance(store.insert_session(&token, account, LoginProvider::Google, now_secs)).await.unwrap();
    browser.cookies.insert("tikk_session".to_owned(), token);
}

async fn set_nickname(browser: &mut Browser, nickname: &str) {
    let resp = without_auto_advance(browser.send(Method::PUT, "/v1/profile/nickname", &json!({ "nickname": nickname }).to_string())).await;
    assert_eq!(resp.status(), 200);
}

async fn create_post(browser: &mut Browser, title: &str, body: &str) -> String {
    let payload = json!({ "title": title, "body": body }).to_string();
    let json: Value = without_auto_advance(async {
        let resp = browser.post("/v1/community/posts", &payload).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    json["post"]["id"].as_str().unwrap().to_owned()
}

async fn create_comment(browser: &mut Browser, post_id: &str, body: &str) -> String {
    let path = format!("/v1/community/posts/{post_id}/comments");
    let payload = json!({ "body": body }).to_string();
    let json: Value = without_auto_advance(async {
        let resp = browser.post(&path, &payload).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    json["comment"]["id"].as_str().unwrap().to_owned()
}

async fn send_chat(browser: &mut Browser, body: &str) -> String {
    let payload = json!({ "body": body }).to_string();
    let json: Value = without_auto_advance(async {
        let resp = browser.post("/v1/community/chat", &payload).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    json["message"]["id"].as_i64().unwrap().to_string()
}

async fn create_report(browser: &mut Browser, target_kind: &str, target_id: &str, reason: &str) -> ReportReceipt {
    let payload = json!({ "targetKind": target_kind, "targetId": target_id, "reason": reason }).to_string();
    let json: Value = without_auto_advance(async {
        let resp = browser.post("/v1/community/reports", &payload).await;
        assert_eq!(resp.status(), 201);
        resp.json().await.unwrap()
    })
    .await;
    ReportReceipt {
        id: json["id"].as_str().unwrap().to_owned(),
        report_count: json["reportCount"].as_i64().unwrap(),
        folded: json["folded"].as_bool().unwrap(),
    }
}

async fn resolve_reports(operator: &mut Browser, post_id: &str, keep_folded: bool) -> bool {
    let path = format!("/v1/ops/community/posts/{post_id}/resolve-reports");
    let payload = json!({ "keepFolded": keep_folded }).to_string();
    let json: Value = without_auto_advance(async {
        let resp = operator.post(&path, &payload).await;
        assert_eq!(resp.status(), 200);
        resp.json().await.unwrap()
    })
    .await;
    json["folded"].as_bool().unwrap()
}

async fn ops_report_ids(operator: &mut Browser) -> BTreeSet<String> {
    let url = format!("{}/v1/ops/community/reports", operator.base);
    let body: Value = without_auto_advance(async {
        let resp = operator.get(&url).await;
        assert_eq!(resp.status(), 200);
        resp.json().await.unwrap()
    })
    .await;
    body["reports"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect()
}

async fn post_detail(browser: &mut Browser, post_id: &str) -> Value {
    let url = format!("{}/v1/community/posts/{post_id}", browser.base);
    without_auto_advance(async {
        let resp = browser.get(&url).await;
        assert_eq!(resp.status(), 200);
        resp.json().await.unwrap()
    })
    .await
}

#[tokio::test]
async fn purger_expires_community_reports_by_reviewed_or_created_retention_and_preserves_post_state() {
    let database = common::sqlite_store().await;
    let store: Store = (*database).clone();
    let pool = SqlitePool::connect_with(SqliteConnectOptions::new().filename(database.database.sqlite_path().unwrap()).read_only(true))
        .await
        .unwrap();
    let clock = Arc::new(ManualClock::new(START_SECS * 1_000));
    let t0 = clock.now_ms();
    let now_secs = clock.now_secs();

    let operator_account = create_account(&store, "ret-op", now_secs).await;
    let alice_account = create_account(&store, "ret-alice", now_secs).await;
    let bob_account = create_account(&store, "ret-bob", now_secs).await;
    let carol_account = create_account(&store, "ret-carol", now_secs).await;
    let dave_account = create_account(&store, "ret-dave", now_secs).await;

    store
        .insert_pending_login(
            NewPendingLogin {
                idp_state: "ret-boot-state-000000000000000000",
                provider: LoginProvider::Google,
                browser_secret: "ret-boot-secret-0000000000000000",
                nonce: "ret-boot-nonce-00000000000000000",
                idp_code_verifier: None,
            },
            now_secs - PENDING_LOGIN_SECONDS - 1,
            100,
        )
        .await
        .unwrap();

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
    config.operator.accounts.insert(operator_account);

    tokio::time::pause();
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let mut server_shutdown = shutdown.clone();
    let app = api::router_with_shutdown(config, store.clone(), TicketSigner::from_seed(&TICKET_SEED).unwrap(), clock.clone(), None, shutdown);
    let server = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                if server_shutdown.wait_for(|done| *done).await.is_err() {
                    std::future::pending::<()>().await;
                }
            })
            .await
            .unwrap();
    });
    tokio::task::yield_now().await;
    tokio::time::advance(Duration::from_millis(1)).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM pending_logins", 0).await;

    let mut serial = 0u64;
    let mut operator = paused_browser(&base);
    let mut alice = paused_browser(&base);
    let mut bob = paused_browser(&base);
    let mut carol = paused_browser(&base);
    let mut dave = paused_browser(&base);
    refresh_session(&store, &mut operator, operator_account, clock.now_secs(), &mut serial).await;
    refresh_session(&store, &mut alice, alice_account, clock.now_secs(), &mut serial).await;
    refresh_session(&store, &mut bob, bob_account, clock.now_secs(), &mut serial).await;
    refresh_session(&store, &mut carol, carol_account, clock.now_secs(), &mut serial).await;
    refresh_session(&store, &mut dave, dave_account, clock.now_secs(), &mut serial).await;

    set_nickname(&mut alice, "보존앨리스").await;
    set_nickname(&mut bob, "보존밥").await;

    let open_post_id = create_post(&mut alice, "열린 신고 대상", "본문입니다").await;
    let open_comment_id = create_comment(&mut bob, &open_post_id, "신고될 댓글").await;
    let open_chat_id = send_chat(&mut alice, "신고될 채팅").await;
    let post1_id = create_post(&mut alice, "접힘 유지 글", "3건 신고로 접힐 글").await;
    let post2_id = create_post(&mut alice, "경계 검토 글", "검토 시각 +1ms 경계 글").await;

    let open_post_rpt_t0 = create_report(&mut bob, "post", &open_post_id, "글 신고 t0").await.id;
    let open_comment_rpt_t0 = create_report(&mut carol, "comment", &open_comment_id, "댓글 신고 t0").await.id;
    let open_chat_rpt_t0 = create_report(&mut dave, "chat", &open_chat_id, "채팅 신고 t0").await.id;

    let post1_rpt_1 = create_report(&mut bob, "post", &post1_id, "글1 신고1").await;
    assert_eq!((post1_rpt_1.report_count, post1_rpt_1.folded), (1, false));
    let post1_rpt_2 = create_report(&mut carol, "post", &post1_id, "글1 신고2").await;
    assert_eq!((post1_rpt_2.report_count, post1_rpt_2.folded), (2, false));
    let post1_rpt_3 = create_report(&mut dave, "post", &post1_id, "글1 신고3").await;
    assert_eq!((post1_rpt_3.report_count, post1_rpt_3.folded), (3, true));
    let post2_rpt = create_report(&mut bob, "post", &post2_id, "글2 신고").await.id;

    clock.advance_ms(1);
    let open_post_rpt_t0_plus_1 = create_report(&mut carol, "post", &open_post_id, "글 신고 t0+1").await.id;

    let t1 = t0 + 10 * DAY_MS;
    clock.advance_ms(t1 - clock.now_ms());
    assert_eq!(clock.now_ms(), t1);
    assert!(resolve_reports(&mut operator, &post1_id, true).await);

    clock.advance_ms(1);
    assert_eq!(clock.now_ms(), t1 + 1);
    assert!(resolve_reports(&mut operator, &post2_id, true).await);

    let plan = retention_query_plan(&pool).await;
    assert!(
        plan.iter().any(|detail| detail.contains("idx_community_reports_retention")),
        "expected idx_community_reports_retention in query plan: {plan:?}"
    );

    assert_eq!(
        ops_report_ids(&mut operator).await,
        BTreeSet::from([
            open_post_rpt_t0,
            open_comment_rpt_t0,
            open_chat_rpt_t0,
            open_post_rpt_t0_plus_1.clone(),
            post1_rpt_1.id.clone(),
            post1_rpt_2.id.clone(),
            post1_rpt_3.id.clone(),
            post2_rpt.clone(),
        ])
    );

    clock.advance_ms((t0 + REPORT_RETENTION_MS) - clock.now_ms());
    assert_eq!(clock.now_ms(), t0 + REPORT_RETENTION_MS);
    tokio::time::advance(Duration::from_secs(60)).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM community_reports", 5).await;

    refresh_session(&store, &mut operator, operator_account, clock.now_secs(), &mut serial).await;
    refresh_session(&store, &mut bob, bob_account, clock.now_secs(), &mut serial).await;

    assert_eq!(
        ops_report_ids(&mut operator).await,
        BTreeSet::from([
            open_post_rpt_t0_plus_1,
            post1_rpt_1.id.clone(),
            post1_rpt_2.id.clone(),
            post1_rpt_3.id.clone(),
            post2_rpt.clone(),
        ])
    );

    clock.advance_ms(1);
    assert_eq!(clock.now_ms(), t0 + 1 + REPORT_RETENTION_MS);
    tokio::time::advance(Duration::from_secs(60)).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM community_reports", 4).await;

    assert_eq!(
        ops_report_ids(&mut operator).await,
        BTreeSet::from([post1_rpt_1.id, post1_rpt_2.id, post1_rpt_3.id, post2_rpt.clone()])
    );

    let open_post_detail = post_detail(&mut operator, &open_post_id).await;
    assert_eq!(open_post_detail["post"]["reportCount"], 2);
    assert_eq!(open_post_detail["post"]["folded"], false);
    assert_eq!(post_db_state(&pool, &open_post_id).await, (2, 0));

    clock.advance_ms((t1 + REPORT_RETENTION_MS) - clock.now_ms());
    assert_eq!(clock.now_ms(), t1 + REPORT_RETENTION_MS);
    tokio::time::advance(Duration::from_secs(60)).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM community_reports", 1).await;

    assert_eq!(ops_report_ids(&mut operator).await, BTreeSet::from([post2_rpt]));

    let post1_detail = post_detail(&mut operator, &post1_id).await;
    assert_eq!(post1_detail["post"]["reportCount"], 3);
    assert_eq!(post1_detail["post"]["folded"], true);
    assert_eq!(post_db_state(&pool, &post1_id).await, (3, 1));

    clock.advance_ms(1);
    assert_eq!(clock.now_ms(), t1 + 1 + REPORT_RETENTION_MS);
    tokio::time::advance(Duration::from_secs(60)).await;
    wait_for_sql_count(&pool, "SELECT COUNT(*) FROM community_reports", 0).await;

    assert!(ops_report_ids(&mut operator).await.is_empty());

    let fresh_report = create_report(&mut bob, "post", &open_post_id, "만료 후 새 신고").await;
    assert_eq!((fresh_report.report_count, fresh_report.folded), (3, true));
    assert_eq!(ops_report_ids(&mut operator).await, BTreeSet::from([fresh_report.id.clone()]));

    tokio::time::advance(Duration::from_secs(60)).await;
    tokio::task::yield_now().await;
    tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(10))).await.unwrap();
    assert_eq!(sql_count(&pool, "SELECT COUNT(*) FROM community_reports").await, 1);
    assert_eq!(ops_report_ids(&mut operator).await, BTreeSet::from([fresh_report.id]));

    stop.send(true).unwrap();
    server.await.unwrap();
}
