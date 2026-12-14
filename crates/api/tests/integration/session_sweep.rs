use crate::common;

use api::clock::{Clock, ManualClock};
use api::config::{ApiConfig, PublicUrl};
use api::store::{NewPendingLogin, PENDING_LOGIN_SECONDS, SESSION_ABSOLUTE_SECONDS, Store};
use common::{Harness, START_SECS, TICKET_SEED};
use contract::session::LoginProvider;
use contract::ticket::{AccountId, TicketSigner};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

async fn outside(path: &std::path::Path) -> SqlitePool {
    SqlitePool::connect_with(SqliteConnectOptions::new().filename(path).foreign_keys(true)).await.unwrap()
}

async fn without_auto_advance<T>(fut: impl Future<Output = T>) -> T {
    let (release, held) = std::sync::mpsc::channel::<()>();
    let (running, started) = tokio::sync::oneshot::channel();
    let holder = tokio::task::spawn_blocking(move || {
        let _ = running.send(());
        let _ = held.recv();
    });
    started.await.unwrap();
    let out = fut.await;
    drop(release);
    holder.await.unwrap();
    out
}

async fn expired_counts(pool: &SqlitePool, now: i64) -> (i64, i64) {
    without_auto_advance(async {
        let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pending_logins WHERE expires_at <= $1").bind(now).fetch_one(pool).await.unwrap();
        let sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE created_at <= $1").bind(now - SESSION_ABSOLUTE_SECONDS).fetch_one(pool).await.unwrap();
        (pending, sessions)
    })
    .await
}

async fn wait_for_purged(pool: &SqlitePool, now: i64) {
    for _ in 0..100 {
        if expired_counts(pool, now).await == (0, 0) {
            return;
        }
        tokio::task::yield_now().await;
        tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(5))).await.unwrap();
    }
    assert_eq!(expired_counts(pool, now).await, (0, 0));
}

#[tokio::test]
async fn start_login_only_submits_one_write_job_without_purging() {
    let harness = Harness::start().await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let expired_at = START_SECS - PENDING_LOGIN_SECONDS - 1;
    let pending = NewPendingLogin {
        idp_state: "expired-state-12345678901234567890",
        provider: LoginProvider::Google,
        browser_secret: "expired-secret-12345678901234567",
        nonce: "expired-nonce-123456789012345678",
        idp_code_verifier: None,
    };
    harness.store.insert_pending_login(pending, expired_at, 100).await.unwrap();

    let pool = outside(&harness.database.sqlite_path().unwrap()).await;
    let before = harness.store.stats().jobs;
    let mut browser = harness.browser();
    let response = browser.get(&format!("{}/v1/auth/google/start", harness.base)).await;
    assert_eq!(response.status(), 302);
    let after = harness.store.stats().jobs;

    assert_eq!(after - before, 1);
    assert_eq!(expired_counts(&pool, START_SECS).await.0, 1);
}

#[tokio::test]
async fn purger_sweeps_on_start_every_sixty_seconds_and_stops_on_shutdown() {
    let database = common::sqlite_store().await;
    let store: Store = (*database).clone();
    let pool = outside(&database.database.sqlite_path().unwrap()).await;
    let clock = Arc::new(ManualClock::new(START_SECS * 1_000));
    let account = AccountId::from_bytes([9; 16]);
    sqlx::query("INSERT INTO accounts (id, provider, created_at, ai_quota_key, terms_version, terms_accepted_at) VALUES ($1, 'google', $2, $3, '2026-12-07', $2)")
        .bind(account.as_bytes().as_slice())
        .bind(START_SECS - SESSION_ABSOLUTE_SECONDS - 10)
        .bind([1u8; 32].as_slice())
        .execute(&pool)
        .await
        .unwrap();
    store
        .insert_pending_login(
            NewPendingLogin {
                idp_state: "boot-expired-state-000000000000000",
                provider: LoginProvider::Google,
                browser_secret: "boot-expired-secret-00000000000000",
                nonce: "boot-expired-nonce-000000000000000",
                idp_code_verifier: None,
            },
            START_SECS - PENDING_LOGIN_SECONDS - 1,
            100,
        )
        .await
        .unwrap();
    store.insert_session("boot-expired-session-000000000000000000000", account, START_SECS - SESSION_ABSOLUTE_SECONDS - 1).await.unwrap();
    assert_eq!(expired_counts(&pool, START_SECS).await, (1, 1));

    tokio::time::pause();
    let config = ApiConfig {
        public_url: PublicUrl::parse("http://127.0.0.1:8080").unwrap(),
        google: None,
        naver: None,
        max_accounts: 100,
        pending_login_limit: 100,
        vault_origin: None,
        internal_token: None,
        catalog_editors: Default::default(),
        operator: Default::default(),
        catalog_token: None,
    };
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let _app = api::router_with_shutdown(config, store.clone(), TicketSigner::from_seed(&TICKET_SEED).unwrap(), clock.clone(), None, shutdown);
    tokio::task::yield_now().await;
    tokio::time::advance(Duration::from_millis(1)).await;

    wait_for_purged(&pool, START_SECS).await;

    let now_before_tick = clock.now_secs();
    without_auto_advance(async {
        store
            .insert_pending_login(
                NewPendingLogin {
                    idp_state: "tick-expired-state-000000000000000",
                    provider: LoginProvider::Google,
                    browser_secret: "tick-expired-secret-00000000000000",
                    nonce: "tick-expired-nonce-000000000000000",
                    idp_code_verifier: None,
                },
                now_before_tick,
                100,
            )
            .await
            .unwrap();
        store.insert_session("tick-expired-session-000000000000000000000", account, now_before_tick).await.unwrap();
    })
    .await;

    clock.advance_ms((SESSION_ABSOLUTE_SECONDS + 1) * 1_000);
    let now_after_advance = clock.now_secs();
    tokio::time::advance(Duration::from_secs(59)).await;
    tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(10))).await.unwrap();
    assert_eq!(expired_counts(&pool, now_after_advance).await, (1, 1));

    tokio::time::advance(Duration::from_secs(1)).await;
    wait_for_purged(&pool, now_after_advance).await;

    stop.send(true).unwrap();
    tokio::task::yield_now().await;
    tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(10))).await.unwrap();

    let after_stop = clock.now_secs();
    without_auto_advance(async {
        store
            .insert_pending_login(
                NewPendingLogin {
                    idp_state: "after-stop-state-00000000000000000",
                    provider: LoginProvider::Google,
                    browser_secret: "after-stop-secret-0000000000000000",
                    nonce: "after-stop-nonce-00000000000000000",
                    idp_code_verifier: None,
                },
                after_stop - PENDING_LOGIN_SECONDS - 1,
                100,
            )
            .await
            .unwrap();
    })
    .await;

    tokio::time::advance(Duration::from_secs(180)).await;
    tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(10))).await.unwrap();
    assert_eq!(expired_counts(&pool, after_stop).await.0, 1);
}

#[tokio::test]
async fn purger_keeps_running_after_a_failed_purge() {
    let database = common::sqlite_store().await;
    let store: Store = (*database).clone();
    let pool = outside(&database.database.sqlite_path().unwrap()).await;
    let clock = Arc::new(ManualClock::new(START_SECS * 1_000));
    store
        .insert_pending_login(
            NewPendingLogin {
                idp_state: "retry-expired-state-00000000000000",
                provider: LoginProvider::Google,
                browser_secret: "retry-expired-secret-0000000000000",
                nonce: "retry-expired-nonce-00000000000000",
                idp_code_verifier: None,
            },
            START_SECS - PENDING_LOGIN_SECONDS - 1,
            100,
        )
        .await
        .unwrap();
    sqlx::query("CREATE TRIGGER fail_purge BEFORE DELETE ON pending_logins BEGIN SELECT RAISE(ABORT, 'forced_purge_failure'); END").execute(&pool).await.unwrap();
    assert_eq!(expired_counts(&pool, START_SECS).await.0, 1);

    tokio::time::pause();
    let config = ApiConfig {
        public_url: PublicUrl::parse("http://127.0.0.1:8080").unwrap(),
        google: None,
        naver: None,
        max_accounts: 100,
        pending_login_limit: 100,
        vault_origin: None,
        internal_token: None,
        catalog_editors: Default::default(),
        operator: Default::default(),
        catalog_token: None,
    };
    let (_stop, shutdown) = tokio::sync::watch::channel(false);
    let _app = api::router_with_shutdown(config, store, TicketSigner::from_seed(&TICKET_SEED).unwrap(), clock, None, shutdown);

    tokio::task::yield_now().await;
    tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(20))).await.unwrap();
    assert_eq!(expired_counts(&pool, START_SECS).await.0, 1);

    without_auto_advance(sqlx::query("DROP TRIGGER fail_purge").execute(&pool)).await.unwrap();
    tokio::time::advance(Duration::from_secs(60)).await;
    wait_for_purged(&pool, START_SECS).await;
}
